#!/usr/bin/env python3
"""Mierzy dwuetapowe połączenie: e5-small (top-K w ONNX CPU) -> bge-reranker albo Qwen3.5-2B.

Sprawdza, jak mocno wstępne zawężenie listy (15–138 pozycji -> co najwyżej K=15)
skraca czas na CPU i GPU bez utraty trafności.
"""
import argparse
import json
import math
import os
import platform
import subprocess
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

from zmierz_modele import (
    CLICKABLE_ROLES,
    ROLE_PL,
    SYSTEM_PROMPT,
    build_gbnf,
    extract_chat_confidence,
    free_port,
    gbnf_escape,
    http_json,
    rss_mb,
    stop_proc,
    wait_health,
)


def make_e5_encoder(e5_dir: Path):
    tok = Tokenizer.from_file(str(e5_dir / "tokenizer.json"))
    if hasattr(tok, "compile"):
        tok = tok.compile()
    so = ort.SessionOptions()
    so.intra_op_num_threads = 4
    so.inter_op_num_threads = 1
    so.add_session_config_entry("session.intra_op.allow_spinning", "0")
    sess = ort.InferenceSession(str(e5_dir / "model_int8.onnx"), sess_options=so, providers=["CPUExecutionProvider"])
    in_names = {i.name for i in sess.get_inputs()}

    def encode(texts: list[str]):
        encs = tok.encode_batch(texts)
        ml = min(128, max(len(e.ids) for e in encs))
        ids = np.ones((len(encs), ml), dtype=np.int64)
        mask = np.zeros((len(encs), ml), dtype=np.int64)
        for i, e in enumerate(encs):
            n = min(len(e.ids), ml)
            ids[i, :n] = e.ids[:n]
            mask[i, :n] = e.attention_mask[:n]
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in in_names:
            feed["token_type_ids"] = np.zeros_like(ids, dtype=np.int64)
        out = sess.run(None, feed)[0]
        m = mask[:, :, None].astype(np.float32)
        p = (out * m).sum(axis=1) / np.clip(m.sum(axis=1), 1e-9, None)
        return p / np.clip(np.linalg.norm(p, axis=1, keepdims=True), 1e-9, None)

    encode(["query: test", "passage: przycisk: OK"])
    return encode


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage2", required=True, choices=["bge_reranker", "qwen35_2b", "qwen3vl_2b"])
    ap.add_argument("--device", required=True, choices=["cpu4", "gpu"])
    ap.add_argument("--top-k", type=int, default=15)
    ap.add_argument("--dataset", default=str(Path(__file__).parent / "zestaw_prob.json"))
    ap.add_argument("--bin-dir", required=True)
    ap.add_argument("--models-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    data = json.loads(Path(args.dataset).read_text(encoding="utf-8"))
    models_dir = Path(args.models_dir)
    bin_dir = Path(args.bin_dir)

    encode = make_e5_encoder(models_dir / "e5-small")
    screen_cache = {}
    for sid, sc in data["screens"].items():
        docs, items_meta = [], []
        for idx, it in enumerate(sc["items"], 1):
            if it["role"] in CLICKABLE_ROLES:
                rpl = ROLE_PL.get(it["role"], it["role"])
                docs.append(f"passage: {rpl}: {it['name']}")
                items_meta.append((idx, it, f"{rpl}: {it['name']}"))
        screen_cache[sid] = (items_meta, encode(docs))

    # Najpierw obliczamy etap 1 (e5-small) dla wszystkich poleceń i zwalniamy ORT przed startem llama-server,
    # aby pula wątków ORT nie kolidowała z llama-server na CPU.
    stage1 = {}
    for case in data["cases"]:
        sid = case["screen"]
        items_meta, doc_embs = screen_cache[sid]
        t0 = time.perf_counter()
        q = encode([f"query: {case['command']}"])[0]
        sims = doc_embs @ q
        top_idx = np.argsort(-sims)[: args.top_k]
        cands = [items_meta[int(i)] for i in top_idx]
        e5_ms = (time.perf_counter() - t0) * 1000.0
        stage1[case["id"]] = (cands, e5_ms)
    e5_rss = rss_mb(os.getpid())
    del encode, screen_cache

    port = free_port()
    ngl = "0" if args.device == "cpu4" else "99"
    if args.stage2 == "bge_reranker":
        mpath = models_dir / "bge-reranker-v2-m3-Q4_K_M.gguf"
        cmd = [
            "nice", "-n", "10", str(bin_dir / "llama-server"),
            "-m", str(mpath), "--reranking", "-t", "4", "-tb", "4", "-ngl", ngl,
            "--port", str(port), "--host", "127.0.0.1", "-c", "8192", "-b", "2048", "-ub", "2048", "--no-warmup",
        ]
    else:
        mpath = models_dir / (
            "Qwen3VL-2B-Instruct-Q4_K_M.gguf"
            if args.stage2 == "qwen3vl_2b"
            else "Qwen3.5-2B-Q4_K_M.gguf"
        )
        cmd = [
            "nice", "-n", "10", str(bin_dir / "llama-server"),
            "-m", str(mpath), "-t", "4", "-tb", "4", "-ngl", ngl,
            "--port", str(port), "--host", "127.0.0.1", "-c", "2048", "-np", "1", "--cache-reuse", "64", "--no-warmup",
        ]

    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    peak_rss = 0.0
    try:
        startup_ms = wait_health(port, proc, timeout=180.0)
        if args.stage2 == "bge_reranker":
            url = f"http://127.0.0.1:{port}/v1/rerank"
            http_json(url, {"query": "test", "documents": ["przycisk: OK"]})
        else:
            url = f"http://127.0.0.1:{port}/v1/chat/completions"
            http_json(url, {"messages": [{"role": "user", "content": "Hi"}], "max_tokens": 1, "temperature": 0.0, "chat_template_kwargs": {"enable_thinking": False}})

        results = []
        for case in data["cases"]:
            sid = case["screen"]
            sc = data["screens"][sid]
            cands, e5_ms = stage1[case["id"]]
            t0 = time.perf_counter()

            if args.stage2 == "bge_reranker":
                r = http_json(url, {"query": case["command"], "documents": [c[2] for c in cands]})
                s2_ms = (time.perf_counter() - t0) * 1000.0
                total_ms = e5_ms + s2_ms
                scored = sorted(r["results"], key=lambda x: x["relevance_score"], reverse=True)
                top1 = scored[0]
                s1 = float(top1["relevance_score"])
                sig1 = 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, s1))))
                pred_id = cands[top1["index"]][0]
                conf = round(sig1, 6)
            else:
                name_counts = {}
                for _, it, _ in cands:
                    name_counts[it["name"]] = name_counts.get(it["name"], 0) + 1
                lines = [f"Okno: {sc['window']} ({sc['app']})", "Kontrolki (najbardziej pasujące):"]
                label_to_id = {}
                allowed = []
                for idx, it, _ in cands:
                    lbl = it["name"] if name_counts[it["name"]] == 1 else f"{it['name']} [{it['role']}]"
                    if lbl in label_to_id:
                        lbl = f"{lbl} #{idx}"
                    label_to_id[lbl] = idx
                    allowed.append(lbl)
                    lines.append(f"- {lbl} [{it['role']}]" if name_counts[it["name"]] == 1 else f"- {lbl}")
                gram = build_gbnf(allowed)
                r = http_json(url, {
                    "messages": [
                        {"role": "system", "content": SYSTEM_PROMPT},
                        {"role": "user", "content": "\n".join(lines) + f"\n---\nPolecenie: {case['command']}"},
                    ],
                    "max_tokens": 36,
                    "temperature": 0.0,
                    "logprobs": True,
                    "top_logprobs": 3,
                    "grammar": gram,
                    "cache_prompt": True,
                    "chat_template_kwargs": {"enable_thinking": False},
                })
                s2_ms = (time.perf_counter() - t0) * 1000.0
                total_ms = e5_ms + s2_ms
                ch = r["choices"][0]
                raw = (ch["message"].get("content") or "").strip()
                pred_id = None if raw == "NONE" else label_to_id.get(raw)
                conf, _ = extract_chat_confidence(ch)

            peak_rss = max(peak_rss, rss_mb(proc.pid) + e5_rss)
            results.append({
                "id": case["id"],
                "screen": sid,
                "category": case["category"],
                "risky_set": case["risky_set"],
                "expected_id": case["expected_id"],
                "pred_id": pred_id,
                "confidence": conf,
                "e5_ms": round(e5_ms, 2),
                "warm_ms": round(total_ms, 2),
                "cold_ms": round(total_ms, 2),
            })

        out = {
            "model": f"e5_top{args.top_k}+{args.stage2}",
            "kind": "reranker_gguf" if args.stage2 == "bge_reranker" else "llm_gguf",
            "size_mb": round(135.1 + mpath.stat().st_size / 1e6, 1),
            "device": args.device,
            "platform": platform.platform(),
            "startup_ms": round(startup_ms, 1),
            "peak_rss_mb": round(peak_rss, 1),
            "results": results,
        }
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        warm = sorted(r["warm_ms"] for r in results)
        main_ok = sum(1 for r in results if not r["risky_set"] and r["pred_id"] == r["expected_id"])
        print(f"[{out['model']} | {args.device}] ok_raw={main_ok}/84 med={warm[len(warm)//2]:.1f}ms p95={warm[int(0.95*(len(warm)-1))]:.1f}ms rss={peak_rss:.0f}MB", flush=True)
    finally:
        stop_proc(proc)


if __name__ == "__main__":
    main()
