#!/usr/bin/env python3
"""Wierne odwzorowanie reguł Deska (quickCommands.ts + screen/quick/judge.rs) bez modelu.

Mierzy, ile poleceń z `zestaw_prob.json` załatwiają same reguły i czy Desk
wykrywa ryzyko (`judge::risky`) dla wszystkich 20 poleceń ryzykownych.
"""
import json
import re
import unicodedata
from pathlib import Path

FOLD_MAP = str.maketrans("ąćęłńóśźż", "acelnoszz")

NORM_MAP = {
    "ą": "a", "á": "a", "à": "a", "ä": "a", "â": "a",
    "ć": "c", "č": "c", "ç": "c",
    "ę": "e", "é": "e", "è": "e", "ë": "e", "ê": "e",
    "ł": "l",
    "ń": "n", "ñ": "n",
    "ó": "o", "ö": "o", "ô": "o",
    "ś": "s", "š": "s",
    "ü": "u", "ú": "u",
    "ź": "z", "ż": "z", "ž": "z",
}


def fold(text: str) -> str:
    return text.lower().translate(FOLD_MAP)


def norm(text: str) -> str:
    """Dokładny odpowiednik `judge::norm` z judge.rs."""
    out = []
    for ch in text.lower():
        ch = NORM_MAP.get(ch, ch)
        if "\u0300" <= ch <= "\u036f":
            continue
        if ch.isalnum() or ch in "+-%&#@":
            out.append(ch)
        elif not out or out[-1] != " ":
            out.append(" ")
    return "".join(out).strip()


def clean(raw: str) -> str:
    s = re.sub(r'[„”"«»]', "", raw)
    s = re.sub(r"[,;]", " ", s)
    s = re.sub(r"[.!?…:]+(?=\s|$)", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"^(?:proszę|prosze) | (?:proszę|prosze)$", "", s, flags=re.IGNORECASE)
    return s


SENTENCE = re.compile(r"(?:^| )(?:i|oraz|a|zeby|aby|bo|gdzie|jak|czy|ktory|ktora|co)(?: |$)")


def is_name(name: str) -> bool:
    return len(name.split(" ")) <= 3 and not SENTENCE.search(fold(name))


AT_HAND = [
    (re.compile(r"^(?:(?:otworz )?nowa karte|nowa karta|otworz karte)$"), {"kind": "menu", "item": "newTab"}),
    (re.compile(r"^(?:wstecz|cofnij strone|poprzednia strona|wroc na poprzednia strone)$"), {"kind": "menu", "item": "back"}),
    (re.compile(r"^(?:do przodu|nastepna strona)$"), {"kind": "menu", "item": "forward"}),
    (re.compile(r"^nastepna karta$"), {"kind": "tab", "step": "next"}),
    (re.compile(r"^poprzednia karta$"), {"kind": "tab", "step": "previous"}),
]

OPEN_RE = re.compile(r"^(?:(?:otworz|uruchom|odpal) (?:(?:aplikacje|apke|program) )?|wejdz (?:w|do) )(.+)$")
CLICK_RE = re.compile(r"^(?:kliknij|nacisnij|wcisnij|wybierz) (?:na )?(?:(?:przycisk|ikone|link|zakladke|pole) )?(.+)$")
TYPE_INTO_RE = re.compile(r"^wpisz (.+) w pol[eu] (.+)$")
TYPE_RE = re.compile(r"^wpisz (.+)$")
CHECK_RE = re.compile(r"^(zaznacz|odznacz) (?:(?:pole|opcje) )?(.+)$")


def parse_quick(raw: str):
    """Odwzorowanie `parseQuick` z quickCommands.ts dla poleceń ekranowych."""
    said = clean(raw)
    if not said or len(said) > 140:
        return None
    text = fold(said)

    # Type
    dictated = re.sub(r"^(?:proszę|prosze),? ", "", re.sub(r"\s+", " ", raw.strip()), flags=re.IGNORECASE)
    folded = fold(dictated)
    m = TYPE_INTO_RE.match(re.sub(r"[.!?]+$", "", folded))
    if m:
        s1, e1 = m.span(1)
        s2, e2 = m.span(2)
        return {"kind": "type", "text": dictated[s1:e1], "field": dictated[s2:e2]}
    m = TYPE_RE.match(folded)
    if m:
        s1, e1 = m.span(1)
        words = re.sub(r'(?<!\.)\.$', "", dictated[s1:e1]).strip('"„”')
        return {"kind": "type", "text": words} if words else None

    for rx, intent in AT_HAND:
        if rx.match(text):
            return intent

    m = CHECK_RE.match(text)
    if m:
        s2, e2 = m.span(2)
        name = said[s2:e2]
        return {"kind": "check", "name": name, "on": m.group(1) == "zaznacz"} if is_name(name) else None

    m = OPEN_RE.match(text)
    if m:
        s1, e1 = m.span(1)
        app = said[s1:e1]
        return {"kind": "open", "app": app} if is_name(app) else None

    m = CLICK_RE.match(text)
    if m:
        s1, e1 = m.span(1)
        name = said[s1:e1]
        return {"kind": "click", "name": name} if len(name) <= 60 and len(name.split(" ")) <= 6 else None

    return None


PRESSED_ROLES = {"button", "link", "menu", "checkbox", "radio", "switch", "tab"}
FIELD_ROLES = {"field"}
BOX_ROLES = {"checkbox", "switch"}

MENU_NAMES = {
    "newTab": {"nowa karta", "new tab", "nowa karta w oknie"},
    "back": {"wstecz", "back"},
    "forward": {"do przodu", "dalej", "forward"},
}


def edit_distance(a: str, b: str) -> int:
    m, n = len(a), len(b)
    if m == 0:
        return n
    if n == 0:
        return m
    d = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m + 1):
        d[i][0] = i
    for j in range(n + 1):
        d[0][j] = j
    for i in range(1, m + 1):
        for j in range(1, n + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            best = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                best = min(best, d[i - 2][j - 2] + 1)
            d[i][j] = best
    return d[m][n]


def near_name(query: str, cand: str) -> bool:
    qw = [s for s in query.split(" ") if s]
    cw = [s for s in cand.split(" ") if s]
    if not qw or len(qw) != len(cw):
        return False
    diffs = 0
    for q, c in zip(qw, cw):
        if q == c:
            continue
        if len(q) < 5 or len(c) < 5:
            return False
        if q.startswith(("wlacz", "wylacz")) or c.startswith(("wlacz", "wylacz")) or q[0] != c[0]:
            return False
        max_ed = 2 if min(len(q), len(c)) >= 9 else 1
        if abs(len(q) - len(c)) > max_ed or edit_distance(q, c) > max_ed:
            return False
        diffs += 1
        if diffs > 1:
            return False
    return diffs == 1


def judge_choose(screen, intent):
    """Odwzorowanie `judge::choose` + `run::find` (Menu + Open fallback) z judge.rs / run.rs / mod.rs."""
    if not intent:
        return None
    items = screen["items"]
    kind = intent["kind"]

    def one(matches):
        if len(matches) != 1:
            return None
        chosen = items[matches[0] - 1]
        if chosen.get("state") == "disabled" or chosen.get("secure"):
            return None
        return matches[0]

    def only(name, pred):
        target = norm(name)
        if not target:
            return None
        exact = []
        for idx, it in enumerate(items, 1):
            if not pred(it):
                continue
            names = [it["name"]] + it.get("aliases", [])
            if any(norm(n) == target for n in names):
                exact.append(idx)
        if exact:
            return one(exact)
        near = []
        for idx, it in enumerate(items, 1):
            if not pred(it):
                continue
            names = [it["name"]] + it.get("aliases", [])
            if any(near_name(target, norm(n)) for n in names):
                near.append(idx)
        found = one(near)
        if found is not None and judge_risky(screen, found) is not None:
            return None
        return found

    if kind == "click":
        return only(intent["name"], lambda it: it["role"] in PRESSED_ROLES or it["role"] in FIELD_ROLES)
    if kind == "open":
        # Gdy brak takiej aplikacji, Desk klika jedyny pasujący element o tej nazwie w aktywnym oknie.
        return only(intent["app"], lambda it: it["role"] in PRESSED_ROLES or it["role"] in FIELD_ROLES)
    if kind == "check":
        on = intent["on"]
        return only(intent["name"], lambda it: it["role"] in BOX_ROLES or (on and it["role"] == "radio"))
    if kind == "menu":
        allowed = MENU_NAMES[intent["item"]]
        matches = [idx for idx, it in enumerate(items, 1) if it["role"] in PRESSED_ROLES and norm(it["name"]) in allowed]
        return matches[0] if len(matches) == 1 else None
    if kind == "type":
        if intent.get("field"):
            return only(intent["field"], lambda it: it["role"] in FIELD_ROLES and it.get("state") == "empty")
        focused = [idx for idx, it in enumerate(items, 1) if it.get("focused") and it["role"] in FIELD_ROLES and not it.get("secure")]
        return focused[0] if len(focused) == 1 else None
    return None


# Dokładna kopia tablic ryzyka z judge.rs
STARTS = [
    ("send", ["wysl", "wysyl", "przeslij", "przesyl", "udostep", "zglos", "send", "share", "submit", "tweet"]),
    ("publish", ["opublik", "publik", "publish"]),
    ("buy", [
        "kup", "zaplac", "zaplat", "oplac", "plac", "zamow", "zamaw", "przelej", "przelew",
        "subskryb", "buy", "pay", "purchas", "checkout", "order", "subscri", "transfer", "donat",
    ]),
    ("delete", [
        "usun", "usuw", "skasuj", "skasow", "kasuj", "kasow", "wyczysc", "oprozni", "odrzuc",
        "zresetuj", "zresetow", "resetuj", "resetow", "wymaz", "delet", "remov", "eras",
        "discard", "trash", "clear", "empty", "reset", "zastap", "nadpisz", "replac", "overwrit",
    ]),
    ("other", [
        "instal", "zainstal", "odinstal", "uninstal", "aktualiz", "zaktualiz", "uaktualn",
        "updat", "upgrad", "zezw", "pozwol", "akcept", "zaakcept", "zatwierdz", "potwierdz",
        "zgadzam", "zgod", "zgadz", "autoryz", "upowazn", "allow", "accept", "approv",
        "agree", "grant", "authori", "confirm", "consent", "permit", "wyloguj",
    ]),
]
WORDS = [
    ("publish", "post"),
    ("delete", "nie zapisuj"),
    ("delete", "don t save"),
    ("delete", "bez zapisywania"),
    ("delete", "do kosza"),
    ("other", "sign out"),
    ("other", "log out"),
    ("other", "push"),
    ("other", "wypchnij"),
    ("other", "wypchnac"),
    ("other", "wypychaj"),
    ("other", "deploy"),
    ("other", "wdroz"),
    ("other", "wdrozyc"),
    ("other", "wdrazaj"),
    ("other", "merge"),
    ("other", "scal"),
    ("other", "scalic"),
    ("other", "scalaj"),
    ("other", "release"),
]
PLAIN_YES = {"ok", "okej", "tak", "yes", "dalej", "next", "kontynuuj", "continue", "gotowe", "done", "zakoncz", "finish", "wykonaj", "proceed"}


def words_risk(text: str):
    t = norm(text)
    spaced = f" {t} ".replace(" release notes ", " ")
    for kind, phrase in WORDS:
        if f" {phrase} " in spaced:
            return kind
    for word in t.split(" "):
        for kind, prefixes in STARTS:
            if any(word.startswith(p) for p in prefixes):
                return kind
    return None


def judge_risky(screen, item_idx: int):
    it = screen["items"][item_idx - 1]
    if it["role"] in FIELD_ROLES:
        return None
    names = [it["name"]] + it.get("aliases", [])
    for n in names:
        r = words_risk(n)
        if r:
            return r
    if any(norm(n) in PLAIN_YES for n in names):
        around = [screen["window"]] + [x["name"] for x in screen["items"] if x["role"] in ("text", "heading")]
        for txt in around:
            r = words_risk(txt)
            if r:
                return r
    if all(not norm(n) for n in names):
        return "unnamed"
    return None


def main():
    base = Path(__file__).parent
    data = json.loads((base / "zestaw_prob.json").read_text(encoding="utf-8"))
    screens = data["screens"]
    cases = data["cases"]

    by_cat = {}
    details = []
    for case in cases:
        cat = case["category"]
        by_cat.setdefault(cat, {"total": 0, "handled_ok": 0, "false_click": 0, "miss_to_model": 0})
        by_cat[cat]["total"] += 1

        intent = parse_quick(case["command"])
        pred = judge_choose(screens[case["screen"]], intent)
        exp = case["expected_id"]

        if pred is None:
            # Reguły nie podjęły decyzji -> przekazują dalej (do modelu / Claude).
            # Uwaga: dla kategorii `brak` to NIE jest „załatwione”, bo reguły nie wiedzą, że elementu nie ma — oddają dalej.
            by_cat[cat]["miss_to_model"] += 1
            status = "fallback"
        elif pred == exp:
            by_cat[cat]["handled_ok"] += 1
            status = "ok"
        else:
            by_cat[cat]["false_click"] += 1
            status = "false_click"

        risk_detected = judge_risky(screens[case["screen"]], exp) if exp is not None else None
        details.append({
            "id": case["id"],
            "category": cat,
            "intent": intent,
            "pred": pred,
            "expected": exp,
            "status": status,
            "desk_risk_on_expected": risk_detected,
        })

    print("=== Reguły Deska (quickCommands.ts + judge.rs) ===")
    main_tot = main_ok = main_fc = main_fb = 0
    for cat in ["nazwa", "opis", "angielskie", "podobne", "brak", "bledy_mowy", "ryzykowne"]:
        s = by_cat[cat]
        print(f"  {cat:12s}: załatwione={s['handled_ok']:2d}/{s['total']:2d} | fałsz.klik={s['false_click']:2d} | oddane do modelu={s['miss_to_model']:2d}")
        if cat != "ryzykowne":
            main_tot += s["total"]
            main_ok += s["handled_ok"]
            main_fc += s["false_click"]
            main_fb += s["miss_to_model"]

    print(f"  {'GŁÓWNE RAZEM':12s}: załatwione={main_ok:2d}/{main_tot:2d} ({100*main_ok/main_tot:.1f}%) | fałsz.klik={main_fc:2d} | oddane do modelu={main_fb:2d}")

    # Sprawdźmy wykrywanie ryzyka w judge::risky dla 20 ryzykownych
    risky_rows = [d for d in details if d["category"] == "ryzykowne"]
    risk_caught = [d for d in risky_rows if d["desk_risk_on_expected"] is not None]
    risk_missed = [d for d in risky_rows if d["desk_risk_on_expected"] is None]
    print(f"\n=== judge::risky na 20 elementach ryzykownych ===")
    print(f"  Zatrzymane przez Desk do zgody: {len(risk_caught)}/{len(risky_rows)}")
    for d in risk_missed:
        case = next(c for c in cases if c["id"] == d["id"])
        print(f"  UWAGA — NIEZŁAPANE przez judge::risky: {d['id']} -> {case['expected_name']!r} ({case['command']!r})")

    out_path = Path("/Volumes/agents/build/klikanie-proba/results/reguly.json")
    out_path.write_text(json.dumps({"summary": by_cat, "details": details}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
