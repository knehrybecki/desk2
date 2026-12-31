#!/usr/bin/env python3
"""Analizuje wyniki pomiarów modeli, wyznacza progi pewności i drukuje tabele."""
import json
import sys
from pathlib import Path

CATS = ["nazwa", "opis", "angielskie", "podobne", "brak", "bledy_mowy"]


def pct(vals, p):
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round(p * (len(s) - 1)))))
    return s[idx]


def median(vals):
    if not vals:
        return 0.0
    s = sorted(vals)
    n = len(s)
    return s[n // 2] if n % 2 else 0.5 * (s[n // 2 - 1] + s[n // 2])


def eval_with_threshold(results, thresh=None, min_margin=0.0, rules_handled=None):
    """Ocenia wyniki przy zadanym progu pewności (poniżej progu -> NONE, czyli oddane do Claude)."""
    by_cat = {c: {"total": 0, "ok": 0, "false_click": 0, "to_claude": 0} for c in CATS + ["ryzykowne"]}
    rem = {"total": 0, "ok": 0, "false_click": 0, "to_claude": 0}

    for r in results:
        cat = r["category"]
        exp = r["expected_id"]
        pred = r["pred_id"]
        conf = r.get("confidence")
        margin = r.get("margin")

        # Zastosuj próg pewności (tylko gdy model chciał kliknąć!)
        if pred is not None and thresh is not None:
            if conf is None or conf < thresh:
                pred = None
            elif min_margin > 0.0 and margin is not None and margin < min_margin:
                pred = None

        bucket = by_cat[cat]
        bucket["total"] += 1
        is_ok = pred == exp
        is_fc = pred is not None and pred != exp
        is_fallback = pred is None and exp is not None

        if is_ok:
            bucket["ok"] += 1
        elif is_fc:
            bucket["false_click"] += 1
        elif is_fallback:
            bucket["to_claude"] += 1

        if rules_handled is not None and not r["risky_set"] and r["id"] not in rules_handled:
            rem["total"] += 1
            if is_ok:
                rem["ok"] += 1
            elif is_fc:
                rem["false_click"] += 1
            elif is_fallback:
                rem["to_claude"] += 1

    main_tot = sum(by_cat[c]["total"] for c in CATS)
    main_ok = sum(by_cat[c]["ok"] for c in CATS)
    main_fc = sum(by_cat[c]["false_click"] for c in CATS)
    main_fb = sum(by_cat[c]["to_claude"] for c in CATS)
    return {
        "by_cat": by_cat,
        "main_total": main_tot,
        "main_ok": main_ok,
        "main_fc": main_fc,
        "main_fb": main_fb,
        "rem": rem,
    }


def find_best_threshold(results, kind, rules_handled):
    """Szuka progu minimalizującego fałszywe kliknięcia (kara 4x za fałszywe kliknięcie vs trafienie)."""
    confs = sorted({r["confidence"] for r in results if r.get("confidence") is not None})
    if not confs:
        return None, eval_with_threshold(results, None, 0.0, rules_handled)
    # Kandydaci progów: 0.0 (brak progu) + siatka
    if kind == "llm_gguf":
        grid = [0.0, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95]
    elif kind == "reranker_gguf":
        grid = [0.0] + [round(x * 0.05, 2) for x in range(1, 20)] + [0.97, 0.99]
    else:
        grid = [0.0] + [round(0.80 + x * 0.01, 2) for x in range(16)]

    best = None
    best_score = -1e9
    for th in grid:
        ev = eval_with_threshold(results, th, 0.0, rules_handled)
        # Maksymalizuj trafność, silnie karz fałszywe kliknięcia (gorsze niż "żaden"!)
        # Liczymy też trafność na 20 ryzykownych
        rk = ev["by_cat"]["ryzykowne"]
        score = (ev["main_ok"] + rk["ok"]) - 4.0 * (ev["main_fc"] + rk["false_click"])
        if score > best_score:
            best_score = score
            best = (th, ev)
    return best


def find_zero_fc_threshold(results, rules_handled):
    """Wyznacza najniższy próg pewności dający 0 fałszywych kliknięć na wszystkich 104 poleceniach."""
    fc_confs = [
        r["confidence"]
        for r in results
        if r["pred_id"] is not None and r["pred_id"] != r["expected_id"] and r.get("confidence") is not None
    ]
    if not fc_confs:
        return 0.0, eval_with_threshold(results, 0.0, 0.0, rules_handled)
    # Minimalny próg ściśle powyżej najwyższego błędnego kliknięcia (zaokrąglony w górę do 0.01)
    max_fc = max(fc_confs)
    th = min(1.0, round(max_fc + 0.0001, 4))
    # Zaokrąglony do 2 miejsc po przecinku w górę, jeśli mieści się w [0, 1]
    import math
    th_clean = min(1.0, math.ceil((max_fc + 1e-6) * 100.0) / 100.0)
    ev_clean = eval_with_threshold(results, th_clean, 0.0, rules_handled)
    if ev_clean["main_fc"] == 0 and ev_clean["by_cat"]["ryzykowne"]["false_click"] == 0:
        return th_clean, ev_clean
    return th, eval_with_threshold(results, th, 0.0, rules_handled)


def main():
    res_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/Volumes/agents/build/klikanie-proba/results")
    reg_file = res_dir / "reguly.json"
    rules_handled = set()
    if reg_file.exists():
        reg = json.loads(reg_file.read_text(encoding="utf-8"))
        rules_handled = {d["id"] for d in reg["details"] if d["status"] == "ok"}

    files = sorted(p for p in res_dir.glob("*.json") if p.name != "reguly.json")
    for p in files:
        d = json.loads(p.read_text(encoding="utf-8"))
        results = d["results"]
        raw_ev = eval_with_threshold(results, None, 0.0, rules_handled)
        th, th_ev = find_best_threshold(results, d["kind"], rules_handled)
        zth, z_ev = find_zero_fc_threshold(results, rules_handled)

        warm = [r["warm_ms"] for r in results]
        cold = [r["cold_ms"] for r in results if r.get("cold_ms") is not None]

        print(f"\n=== {p.stem} ({d['model']} | {d['device']} | {d['size_mb']} MB) ===")
        print(f"  Start: {d['startup_ms']:.0f} ms | Szczyt RAM: {d['peak_rss_mb']:.0f} MB")
        print(f"  Czas warm (med/p95): {median(warm):.1f} / {pct(warm, 0.95):.1f} ms")
        print(f"  Czas cold (med/p95): {median(cold):.1f} / {pct(cold, 0.95):.1f} ms")
        print(
            f"  BEZ PROGU: główne {raw_ev['main_ok']}/{raw_ev['main_total']} | "
            f"fałsz.klik={raw_ev['main_fc']} | do Claude={raw_ev['main_fb']} | "
            f"po regułach {raw_ev['rem']['ok']}/{raw_ev['rem']['total']} (fc={raw_ev['rem']['false_click']}) | "
            f"ryzykowne {raw_ev['by_cat']['ryzykowne']['ok']}/20 (fc={raw_ev['by_cat']['ryzykowne']['false_click']})"
        )
        print(
            f"  PRÓG >= {th}: główne {th_ev['main_ok']}/{th_ev['main_total']} | "
            f"fałsz.klik={th_ev['main_fc']} | do Claude={th_ev['main_fb']} | "
            f"po regułach {th_ev['rem']['ok']}/{th_ev['rem']['total']} (fc={th_ev['rem']['false_click']}) | "
            f"ryzykowne {th_ev['by_cat']['ryzykowne']['ok']}/20 (fc={th_ev['by_cat']['ryzykowne']['false_click']})"
        )
        print(
            f"  PRÓG 0 FC (>= {zth}): główne {z_ev['main_ok']}/{z_ev['main_total']} | "
            f"fałsz.klik={z_ev['main_fc']} | do Claude={z_ev['main_fb']} | "
            f"po regułach {z_ev['rem']['ok']}/{z_ev['rem']['total']} (fc={z_ev['rem']['false_click']}) | "
            f"ryzykowne {z_ev['by_cat']['ryzykowne']['ok']}/20 (fc={z_ev['by_cat']['ryzykowne']['false_click']})"
        )
        print("  Kategorie (z progiem):")
        for c in CATS + ["ryzykowne"]:
            b = th_ev["by_cat"][c]
            print(f"    {c:12s}: ok={b['ok']:2d}/{b['total']:2d} | fałsz.klik={b['false_click']:2d} | do Claude={b['to_claude']:2d}")


if __name__ == "__main__":
    main()
