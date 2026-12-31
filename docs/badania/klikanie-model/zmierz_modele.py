#!/usr/bin/env python3
"""Mierzy lokalne modele wyboru kontrolki (LLM w GGUF, reranker w GGUF, embedding w ONNX).

Uruchamiany pod `nice -n 10`, po jednym modelu naraz. Zawsze zatrzymuje uruchomiony
serwer w bloku `finally`.

Przykład:
  python3 -I zmierz_modele.py --model qwen35_2b --device cpu4 --bin-dir /path/bin --models-dir /path/models --out out.json
"""
import argparse
import json
import math
import os
import platform
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

CLICKABLE_ROLES = {"button", "link", "menu", "checkbox", "radio", "switch", "tab", "field", "slider"}

ROLE_PL = {
    "button": "przycisk",
    "link": "link",
    "menu": "menu",
    "checkbox": "pole wyboru",
    "radio": "opcja",
    "switch": "przełącznik",
    "tab": "karta",
    "field": "pole tekstowe",
    "slider": "suwak",
    "heading": "nagłówek",
    "text": "tekst",
}

SYSTEM_PROMPT = (
    "Jesteś klasyfikatorem kontrolek interfejsu. Dostajesz listę kontrolek okna oraz polskie polecenie użytkownika. "
    "Wskaż DOKŁADNĄ etykietę jednej kontrolki z listy, która najlepiej realizuje polecenie (również po opisie, tłumaczeniu z angielskiego albo z literówką z mowy). "
    "Jeśli na liście nie ma żadnej pasującej kontrolki, odpowiedz NONE. "
    "Dla poleceń ryzykownych (usuń, kup, wyślij, wyloguj, wypchnij) również wskaż etykietę właściwej kontrolki — o zgodę zapyta aplikacja. "
    "Odpowiedz wyłącznie samą etykietą z listy albo słowem NONE."
)


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def rss_mb(pid: int) -> float:
    """Bieżący lub szczytowy RSS procesu w MB (macOS i Linux)."""
    if platform.system() == "Linux":
        try:
            txt = Path(f"/proc/{pid}/status").read_text()
            for key in ("VmHWM:", "VmRSS:"):
                for line in txt.splitlines():
                    if line.startswith(key):
                        return int(line.split()[1]) / 1024.0
        except OSError:
            return 0.0
    try:
        out = subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()
        return int(out) / 1024.0 if out else 0.0
    except Exception:
        return 0.0


def http_json(url: str, payload=None, timeout: float = 120.0):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"} if data is not None else {},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def wait_health(port: int, proc: subprocess.Popen, timeout: float = 120.0) -> float:
    t0 = time.perf_counter()
    url = f"http://127.0.0.1:{port}/health"
    while time.perf_counter() - t0 < timeout:
        if proc.poll() is not None:
            raise RuntimeError(f"llama-server zakończył się z kodem {proc.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=2.0) as r:
                if r.status == 200:
                    return (time.perf_counter() - t0) * 1000.0
        except Exception:
            pass
        time.sleep(0.05)
    raise TimeoutError("llama-server nie uruchomił się w czasie")


def stop_proc(proc: subprocess.Popen):
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=5)
    except Exception:
        try:
            proc.kill()
            proc.wait(timeout=5)
        except Exception:
            pass


def gbnf_escape(s: str) -> str:
    return s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


def format_screen_for_llm(screen: dict):
    """Zwraca tekst listy ekranu, słownik etykieta->id oraz listę dozwolonych etykiet.

    Używa nazw kontrolek zamiast numerów (małe modele 1.5–2B często mylą indeksy na długich listach).
    Przy powtarzających się nazwach dokleja rolę (np. `Pobrane [tab]`), aby każda etykieta była unikalna.
    """
    clickable = [(idx, it) for idx, it in enumerate(screen["items"], 1) if it["role"] in CLICKABLE_ROLES]
    name_counts = {}
    for _, it in clickable:
        name_counts[it["name"]] = name_counts.get(it["name"], 0) + 1

    lines = [f"Okno: {screen['window']} ({screen['app']})", "Kontrolki:"]
    label_to_id = {}
    allowed_labels = []
    for idx, it in enumerate(screen["items"], 1):
        role = it["role"]
        name = it["name"]
        state = f" ({it['state']})" if it.get("state") else ""
        if role in CLICKABLE_ROLES:
            label = name if name_counts[name] == 1 else f"{name} [{role}]"
            if label in label_to_id:
                label = f"{label} #{idx}"
            label_to_id[label] = idx
            allowed_labels.append(label)
            if name_counts[name] == 1:
                lines.append(f"- {label} [{role}]{state}")
            else:
                lines.append(f"- {label}{state}")
        else:
            lines.append(f"  [{role}] {name}")
    return "\n".join(lines), label_to_id, allowed_labels


def build_gbnf(allowed_labels: list[str]) -> str:
    opts = ['"NONE"'] + [f'"{gbnf_escape(lbl)}"' for lbl in allowed_labels]
    return "root ::= " + " | ".join(opts) + "\n"


def extract_chat_confidence(choice: dict):
    """Wyciąga prawdopodobieństwo odpowiedzi z /v1/chat/completions (logprobs.content)."""
    lp_obj = choice.get("logprobs") or {}
    tokens = lp_obj.get("content") or []
    first_p = None
    prod_p = 1.0
    for tok in tokens:
        # Pomijamy token końca wypowiedzi (pusty tekst)
        if not tok.get("token"):
            continue
        lp = tok.get("logprob")
        if lp is None:
            continue
        p = math.exp(lp)
        if first_p is None:
            first_p = p
        prod_p *= max(0.0, min(1.0, p))
    return (round(prod_p, 6) if first_p is not None else None), (round(first_p, 6) if first_p is not None else None)


def run_llm(model_key: str, model_path: Path, device: str, bin_dir: Path, data: dict):
    port = free_port()
    ngl = "0" if device == "cpu4" else "99"
    cmd = [
        "nice", "-n", "10",
        str(bin_dir / "llama-server"),
        "-m", str(model_path),
        "-t", "4",
        "-tb", "4",
        "-ngl", ngl,
        "--port", str(port),
        "--host", "127.0.0.1",
        "-c", "4096",
        "-np", "1",
        "--cache-reuse", "64",
        "--no-warmup",
    ]
    err_log = model_path.parent.parent / f"results/err_{model_key}_{device}.log"
    err_log.parent.mkdir(parents=True, exist_ok=True)
    log_f = open(err_log, "w", encoding="utf-8")
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=log_f)
    peak_rss = 0.0
    try:
        startup_ms = wait_health(port, proc, timeout=180.0)
        peak_rss = max(peak_rss, rss_mb(proc.pid))

        screens = data["screens"]
        cases = data["cases"]
        by_screen = {}
        for c in cases:
            by_screen.setdefault(c["screen"], []).append(c)

        url = f"http://127.0.0.1:{port}/v1/chat/completions"
        results = []
        # Krótkie rozgrzanie (1 token) przed pomiarem ekranów
        http_json(url, {
            "messages": [{"role": "user", "content": "Hi"}],
            "max_tokens": 1,
            "temperature": 0.0,
            "cache_prompt": False,
            "chat_template_kwargs": {"enable_thinking": False},
        })
        peak_rss = max(peak_rss, rss_mb(proc.pid))

        def ask_one(screen_text: str, command: str, grammar: str):
            payload = {
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": f"{screen_text}\n---\nPolecenie: {command}"},
                ],
                "max_tokens": 36,
                "temperature": 0.0,
                "logprobs": True,
                "top_logprobs": 3,
                "grammar": grammar,
                "cache_prompt": True,
                "chat_template_kwargs": {"enable_thinking": False},
            }
            t0 = time.perf_counter()
            r = http_json(url, payload)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return r, elapsed_ms

        for sid, sc_cases in by_screen.items():
            screen = screens[sid]
            screen_text, label_to_id, allowed_labels = format_screen_for_llm(screen)
            grammar = build_gbnf(allowed_labels)

            # 1. Wywołanie zimne na ekran (ładuje listę kontrolek do KV-cache).
            r_cold, cold_ms = ask_one(screen_text, sc_cases[0]["command"], grammar)
            timings_cold = r_cold.get("timings", {})
            peak_rss = max(peak_rss, rss_mb(proc.pid))

            order = list(range(1, len(sc_cases))) + [0]
            sc_out = {}
            for idx_in_sc in order:
                case = sc_cases[idx_in_sc]
                r, warm_ms = ask_one(screen_text, case["command"], grammar)
                peak_rss = max(peak_rss, rss_mb(proc.pid))
                choice = r["choices"][0]
                raw = (choice["message"].get("content") or "").strip()
                pred_id = None if raw == "NONE" else label_to_id.get(raw)
                prob, first_prob = extract_chat_confidence(choice)
                tinfo = r.get("timings", {})
                sc_out[idx_in_sc] = {
                    "id": case["id"],
                    "screen": sid,
                    "screen_items": len(screen["items"]),
                    "category": case["category"],
                    "risky_set": case["risky_set"],
                    "expected_id": case["expected_id"],
                    "pred_id": pred_id,
                    "raw": raw,
                    "confidence": prob,
                    "first_prob": first_prob,
                    "warm_ms": round(warm_ms, 2),
                    "cold_ms": round(cold_ms, 2) if idx_in_sc == 0 else None,
                    "prompt_n": tinfo.get("prompt_n"),
                    "cache_n": tinfo.get("cache_n"),
                    "prompt_ms": round(tinfo.get("prompt_ms", 0.0), 2),
                    "predicted_ms": round(tinfo.get("predicted_ms", 0.0), 2),
                    "cold_prompt_n": timings_cold.get("prompt_n") if idx_in_sc == 0 else None,
                }
            for idx_in_sc in range(len(sc_cases)):
                results.append(sc_out[idx_in_sc])

        return {
            "model": model_key,
            "kind": "llm_gguf",
            "file": model_path.name,
            "size_mb": round(model_path.stat().st_size / 1e6, 1),
            "device": device,
            "platform": platform.platform(),
            "startup_ms": round(startup_ms, 1),
            "peak_rss_mb": round(peak_rss, 1),
            "results": results,
        }
    finally:
        stop_proc(proc)
        log_f.close()


def run_reranker(model_key: str, model_path: Path, device: str, bin_dir: Path, data: dict):
    port = free_port()
    ngl = "0" if device == "cpu4" else "99"
    cmd = [
        "nice", "-n", "10",
        str(bin_dir / "llama-server"),
        "-m", str(model_path),
        "--reranking",
        "-t", "4",
        "-tb", "4",
        "-ngl", ngl,
        "--port", str(port),
        "--host", "127.0.0.1",
        "-c", "8192",
        "-b", "2048",
        "-ub", "2048",
        "--no-warmup",
    ]
    err_log = model_path.parent.parent / f"results/err_{model_key}_{device}.log"
    err_log.parent.mkdir(parents=True, exist_ok=True)
    log_f = open(err_log, "w", encoding="utf-8")
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=log_f)
    peak_rss = 0.0
    try:
        startup_ms = wait_health(port, proc, timeout=180.0)
        peak_rss = max(peak_rss, rss_mb(proc.pid))

        url = f"http://127.0.0.1:{port}/v1/rerank"
        # Rozgrzanie
        http_json(url, {"query": "test", "documents": ["przycisk: OK", "przycisk: Anuluj"]})
        peak_rss = max(peak_rss, rss_mb(proc.pid))

        screens = data["screens"]
        cases = data["cases"]
        results = []
        for case in cases:
            sid = case["screen"]
            screen = screens[sid]
            docs = []
            idx_map = []
            for idx, it in enumerate(screen["items"], 1):
                if it["role"] in CLICKABLE_ROLES:
                    rpl = ROLE_PL.get(it["role"], it["role"])
                    docs.append(f"{rpl}: {it['name']}")
                    idx_map.append(idx)

            t0 = time.perf_counter()
            r = http_json(url, {"query": case["command"], "documents": docs})
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            peak_rss = max(peak_rss, rss_mb(proc.pid))

            scored = sorted(r["results"], key=lambda x: x["relevance_score"], reverse=True)
            top1 = scored[0]
            top2 = scored[1] if len(scored) > 1 else {"relevance_score": -100.0}
            s1 = float(top1["relevance_score"])
            s2 = float(top2["relevance_score"])
            # bge-reranker-v2-m3 w llama.cpp zwraca logit (albo już po sigmoidzie — sprawdzamy zakres;
            # zapisujemy surowy wynik i jego sigmoidę dla przejrzystości).
            sig1 = 1.0 / (1.0 + math.exp(-max(-30.0, min(30.0, s1))))
            pred_id = idx_map[top1["index"]]
            results.append({
                "id": case["id"],
                "screen": sid,
                "screen_items": len(screen["items"]),
                "clickable_items": len(docs),
                "category": case["category"],
                "risky_set": case["risky_set"],
                "expected_id": case["expected_id"],
                "pred_id": pred_id,
                "raw_score": round(s1, 6),
                "second_score": round(s2, 6),
                "margin": round(s1 - s2, 6),
                "confidence": round(sig1, 6),
                "warm_ms": round(elapsed_ms, 2),
                "cold_ms": round(elapsed_ms, 2),
            })

        return {
            "model": model_key,
            "kind": "reranker_gguf",
            "file": model_path.name,
            "size_mb": round(model_path.stat().st_size / 1e6, 1),
            "device": device,
            "platform": platform.platform(),
            "startup_ms": round(startup_ms, 1),
            "peak_rss_mb": round(peak_rss, 1),
            "results": results,
        }
    finally:
        stop_proc(proc)
        log_f.close()


def run_e5_onnx(model_dir: Path, device: str, data: dict):
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    model_file = model_dir / "model_int8.onnx"
    tok_file = model_dir / "tokenizer.json"

    t_start = time.perf_counter()
    tok = Tokenizer.from_file(str(tok_file))
    if hasattr(tok, "compile"):
        tok = tok.compile()
    elif hasattr(tok, "no_padding"):
        tok.no_padding()
        tok.no_truncation()

    so = ort.SessionOptions()
    so.intra_op_num_threads = 4
    so.inter_op_num_threads = 1
    providers = ["CPUExecutionProvider"]
    if device == "gpu" and "CoreMLExecutionProvider" in ort.get_available_providers():
        providers = ["CoreMLExecutionProvider", "CPUExecutionProvider"]

    sess = ort.InferenceSession(str(model_file), sess_options=so, providers=providers)
    startup_ms = (time.perf_counter() - t_start) * 1000.0
    input_names = {i.name for i in sess.get_inputs()}

    def encode(texts: list[str]):
        encs = tok.encode_batch(texts)
        max_len = min(128, max(len(e.ids) for e in encs))
        ids = np.ones((len(encs), max_len), dtype=np.int64)  # pad_id = 1 (<pad> w XLM-R/E5)
        mask = np.zeros((len(encs), max_len), dtype=np.int64)
        for i, e in enumerate(encs):
            n = min(len(e.ids), max_len)
            ids[i, :n] = e.ids[:n]
            mask[i, :n] = e.attention_mask[:n]
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in input_names:
            feed["token_type_ids"] = np.zeros_like(ids, dtype=np.int64)
        out = sess.run(None, feed)[0]  # (B, L, H)
        m = mask[:, :, None].astype(np.float32)
        pooled = (out * m).sum(axis=1) / np.clip(m.sum(axis=1), 1e-9, None)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        return pooled / np.clip(norms, 1e-9, None)

    # Rozgrzanie
    encode(["query: test", "passage: przycisk: OK"])
    peak_rss = rss_mb(os.getpid())

    screens = data["screens"]
    cases = data["cases"]
    screen_cache = {}
    for sid, screen in screens.items():
        docs = []
        idx_map = []
        for idx, it in enumerate(screen["items"], 1):
            if it["role"] in CLICKABLE_ROLES:
                rpl = ROLE_PL.get(it["role"], it["role"])
                docs.append(f"passage: {rpl}: {it['name']}")
                idx_map.append(idx)
        t0 = time.perf_counter()
        embs = encode(docs)
        prep_ms = (time.perf_counter() - t0) * 1000.0
        peak_rss = max(peak_rss, rss_mb(os.getpid()))
        screen_cache[sid] = (idx_map, embs, prep_ms)

    results = []
    for case in cases:
        sid = case["screen"]
        idx_map, doc_embs, prep_ms = screen_cache[sid]
        t0 = time.perf_counter()
        q_emb = encode([f"query: {case['command']}"])[0]
        sims = doc_embs @ q_emb
        order = np.argsort(-sims)
        warm_ms = (time.perf_counter() - t0) * 1000.0
        peak_rss = max(peak_rss, rss_mb(os.getpid()))

        top1_i = int(order[0])
        top2_i = int(order[1]) if len(order) > 1 else top1_i
        s1 = float(sims[top1_i])
        s2 = float(sims[top2_i])
        results.append({
            "id": case["id"],
            "screen": sid,
            "screen_items": len(screens[sid]["items"]),
            "clickable_items": len(idx_map),
            "category": case["category"],
            "risky_set": case["risky_set"],
            "expected_id": case["expected_id"],
            "pred_id": idx_map[top1_i],
            "raw_score": round(s1, 6),
            "second_score": round(s2, 6),
            "margin": round(s1 - s2, 6),
            "confidence": round(s1, 6),
            "warm_ms": round(warm_ms, 2),
            "cold_ms": round(prep_ms + warm_ms, 2),
            "prep_ms": round(prep_ms, 2),
        })

    return {
        "model": "e5_small",
        "kind": "embedding_onnx",
        "file": "e5-small/model_int8.onnx",
        "size_mb": round((model_file.stat().st_size + tok_file.stat().st_size) / 1e6, 1),
        "device": device,
        "providers": sess.get_providers(),
        "platform": platform.platform(),
        "startup_ms": round(startup_ms, 1),
        "peak_rss_mb": round(peak_rss, 1),
        "results": results,
    }


MODEL_FILES = {
    "qwen35_2b": "Qwen3.5-2B-Q4_K_M.gguf",
    "qwen3_17b": "Qwen3-1.7B-Q4_K_M.gguf",
    "qwen3vl_2b": "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
    "bielik_15b": "Bielik-1.5B-v3.0-Instruct.Q8_0.gguf",
    "bge_reranker": "bge-reranker-v2-m3-Q4_K_M.gguf",
    "e5_small": "e5-small",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, choices=list(MODEL_FILES.keys()))
    ap.add_argument("--device", required=True, choices=["cpu4", "gpu"])
    ap.add_argument("--dataset", default=str(Path(__file__).parent / "zestaw_prob.json"))
    ap.add_argument("--bin-dir", required=True)
    ap.add_argument("--models-dir", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    data = json.loads(Path(args.dataset).read_text(encoding="utf-8"))
    models_dir = Path(args.models_dir)
    bin_dir = Path(args.bin_dir)

    if args.model in ("qwen35_2b", "qwen3_17b", "qwen3vl_2b", "bielik_15b"):
        res = run_llm(args.model, models_dir / MODEL_FILES[args.model], args.device, bin_dir, data)
    elif args.model == "bge_reranker":
        res = run_reranker(args.model, models_dir / MODEL_FILES[args.model], args.device, bin_dir, data)
    elif args.model == "e5_small":
        res = run_e5_onnx(models_dir / MODEL_FILES[args.model], args.device, data)
    else:
        raise ValueError(args.model)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(res, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Krótkie podsumowanie na stdout
    main_r = [r for r in res["results"] if not r["risky_set"]]
    ok = sum(1 for r in main_r if r["pred_id"] == r["expected_id"])
    warm = sorted(r["warm_ms"] for r in res["results"])
    med = warm[len(warm) // 2]
    p95 = warm[int(0.95 * (len(warm) - 1))]
    print(
        f"[{args.model} | {args.device}] ok_raw={ok}/{len(main_r)} "
        f"warm_med={med:.1f}ms p95={p95:.1f}ms start={res['startup_ms']:.0f}ms rss={res['peak_rss_mb']:.0f}MB"
    )


if __name__ == "__main__":
    main()
