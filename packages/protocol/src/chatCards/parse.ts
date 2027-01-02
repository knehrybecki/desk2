/** Strict parser, validator, safety filter, and plain-text fallback for `desk-karta` JSON blocks. */
import { formatCardFallbackText, type CardLocale } from "./compute";
import {
  CHAT_CARD_FENCE,
  CHAT_CARD_KINDS,
  CHAT_CARD_LIMITS,
  SCHEMAT_CHANGES,
  SCHEMAT_ICONS,
  type ChatCard,
  type ChatCardKind,
  type ChatCardParseResult,
  type OsItem,
  type PlanPytanie,
  type PracaItem,
  type RysunekAlign,
  type RysunekStroke,
  type SchematChange,
  type SchematEdge,
  type SchematIcon,
  type SchematNode,
  type SprawaItem,
  type WykresSeries,
} from "./types";

const HTML_TAG_RE = /<\/?[a-z!][^>]*>/i;
const DANGEROUS_SCHEME_RE = /\b(?:javascript|vbscript|data|file)\s*:/i;
const EVENT_HANDLER_RE = /\bon[a-z]+\s*=/i;
const NETWORK_URL_RE = /(?:https?|ftp):\/\/|(?:^|[\s("'])\/\/[a-z0-9.-]+\.[a-z]{2,}/i;
const ARTIFACT_REF_RE = /^artifact:[a-z0-9][a-z0-9._-]{0,120}(?:\/v\d+)?$/i;

/** True if text contains HTML markup, event handlers, dangerous schemes, or network URLs. */
export function hasUnsafeCardText(text: string): boolean {
  return (
    HTML_TAG_RE.test(text) ||
    DANGEROUS_SCHEME_RE.test(text) ||
    EVENT_HANDLER_RE.test(text) ||
    NETWORK_URL_RE.test(text)
  );
}

/** Strips HTML tags and URLs so fallback text is always safe to display as plain text. */
export function sanitizeFallbackText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, "")
    .replace(/(?:https?|ftp):\/\/\S+/gi, "[link]")
    .replace(/\b(?:javascript|vbscript|data|file):\S+/gi, "")
    .trim()
    .slice(0, CHAT_CARD_LIMITS.maxTextFallbackChars);
}

/**
 * Only safe local project-relative paths or `artifact:<id>` references are allowed in `porownanie`.
 * Rejects network URLs, protocol-relative URLs, data/file/js schemes, backslashes, and `..` traversal.
 */
export function isSafeCardImageRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > CHAT_CARD_LIMITS.porownanie.maxRefChars) return false;
  if (hasUnsafeCardText(trimmed)) return false;
  if (ARTIFACT_REF_RE.test(trimmed)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || trimmed.startsWith("~")) return false;
  if (trimmed.includes("\\") || trimmed.includes("\0")) return false;
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === ".." || seg === "" || seg === ".")) return false;
  return /^[a-z0-9._/\- ]+$/i.test(trimmed);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkStr(v: unknown, maxLen: number, field: string, opts?: { allowEmpty?: boolean }): string | { err: string } {
  if (typeof v !== "string") return { err: `${field} must be a string` };
  const trimmed = v.trim();
  if (!opts?.allowEmpty && !trimmed) return { err: `${field} is empty` };
  if (trimmed.length > maxLen) return { err: `${field} exceeds ${maxLen} characters` };
  if (hasUnsafeCardText(trimmed)) return { err: `${field} contains disallowed HTML or URL` };
  return trimmed;
}

function checkOptStr(v: unknown, maxLen: number, field: string): string | undefined | { err: string } {
  if (v === undefined || v === null) return undefined;
  return checkStr(v, maxLen, field, { allowEmpty: true });
}

function checkNum(v: unknown, min: number, max: number, field: string): number | { err: string } {
  if (typeof v !== "number" || !Number.isFinite(v)) return { err: `${field} must be a finite number` };
  if (v < min || v > max) return { err: `${field} out of range [${min}, ${max}]` };
  return v;
}

function isErr(v: unknown): v is { err: string } {
  return isPlainObject(v) && typeof v.err === "string";
}

function extractFallbackFromObject(obj: Record<string, unknown>): { fallbackText: string; summaryLines: string[] } {
  const rawTekst = typeof obj.tekst === "string" ? sanitizeFallbackText(obj.tekst) : "";
  const summaryLines: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    if (key === "tekst" || key === "karta") continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      summaryLines.push(`${sanitizeFallbackText(key)}: ${sanitizeFallbackText(String(value))}`);
    } else if (Array.isArray(value)) {
      summaryLines.push(`${sanitizeFallbackText(key)}: ${value.length} items`);
    }
    if (summaryLines.length >= 12) break;
  }
  return {
    fallbackText: rawTekst || summaryLines.join("\n"),
    summaryLines,
  };
}

function extractTekstFromBrokenJson(raw: string): string {
  const match = /"tekst"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(raw);
  if (!match) return "";
  try {
    const decoded = JSON.parse(`"${match[1]}"`);
    return typeof decoded === "string" ? sanitizeFallbackText(decoded) : "";
  } catch {
    return sanitizeFallbackText(match[1] ?? "");
  }
}

function invalid(
  reason: string,
  obj?: Record<string, unknown>,
  raw = "",
): ChatCardParseResult {
  if (obj) {
    const { fallbackText, summaryLines } = extractFallbackFromObject(obj);
    return {
      status: "invalid",
      reason,
      kind: typeof obj.karta === "string" ? sanitizeFallbackText(obj.karta) : undefined,
      title: typeof obj.tytul === "string" ? sanitizeFallbackText(obj.tytul) : undefined,
      fallbackText: fallbackText || sanitizeFallbackText(raw),
      summaryLines,
    };
  }
  const fromTekst = extractTekstFromBrokenJson(raw);
  return {
    status: "invalid",
    reason,
    fallbackText: fromTekst || sanitizeFallbackText(raw),
    summaryLines: [],
  };
}

function parseSprawy(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  if (!Array.isArray(obj.pozycje)) return invalid("pozycje must be an array", obj);
  if (obj.pozycje.length > CHAT_CARD_LIMITS.sprawy.maxItems) {
    return invalid(`too many sprawy items (max ${CHAT_CARD_LIMITS.sprawy.maxItems})`, obj);
  }
  const seenIds = new Set<string>();
  const pozycje: SprawaItem[] = [];
  for (let i = 0; i < obj.pozycje.length; i += 1) {
    const raw = obj.pozycje[i];
    if (!isPlainObject(raw)) return invalid(`pozycje[${i}] must be an object`, obj);
    const id = checkStr(raw.id, CHAT_CARD_LIMITS.maxIdChars, `pozycje[${i}].id`);
    if (isErr(id)) return invalid(id.err, obj);
    if (seenIds.has(id)) return invalid(`duplicate sprawy id: ${id}`, obj);
    seenIds.add(id);
    const gdzie = checkStr(raw.gdzie, CHAT_CARD_LIMITS.maxTitleChars, `pozycje[${i}].gdzie`);
    if (isErr(gdzie)) return invalid(gdzie.err, obj);
    const pytanie = checkStr(raw.pytanie, CHAT_CARD_LIMITS.maxShortTextChars, `pozycje[${i}].pytanie`);
    if (isErr(pytanie)) return invalid(pytanie.err, obj);
    const krotko = checkOptStr(raw.krotko, CHAT_CARD_LIMITS.maxTitleChars, `pozycje[${i}].krotko`);
    if (isErr(krotko)) return invalid(krotko.err, obj);
    if (!Array.isArray(raw.opcje) || raw.opcje.length < 1 || raw.opcje.length > CHAT_CARD_LIMITS.sprawy.maxOptions) {
      return invalid(`pozycje[${i}].opcje must have 1..${CHAT_CARD_LIMITS.sprawy.maxOptions} options`, obj);
    }
    const opcje: string[] = [];
    for (let j = 0; j < raw.opcje.length; j += 1) {
      const opt = checkStr(raw.opcje[j], CHAT_CARD_LIMITS.sprawy.maxOptionChars, `pozycje[${i}].opcje[${j}]`);
      if (isErr(opt)) return invalid(opt.err, obj);
      opcje.push(opt);
    }
    pozycje.push({ id, gdzie, pytanie, ...(krotko ? { krotko } : {}), opcje });
  }
  return {
    status: "ok",
    card: { karta: "sprawy", tytul, ...(tekst ? { tekst } : {}), ...(brak ? { brak } : {}), pozycje },
    empty: pozycje.length === 0,
  };
}

function parsePrace(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  if (!Array.isArray(obj.pozycje)) return invalid("pozycje must be an array", obj);
  if (obj.pozycje.length > CHAT_CARD_LIMITS.prace.maxItems) {
    return invalid(`too many prace items (max ${CHAT_CARD_LIMITS.prace.maxItems})`, obj);
  }
  const pozycje: PracaItem[] = [];
  for (let i = 0; i < obj.pozycje.length; i += 1) {
    const raw = obj.pozycje[i];
    if (!isPlainObject(raw)) return invalid(`pozycje[${i}] must be an object`, obj);
    const nazwa = checkStr(raw.nazwa, CHAT_CARD_LIMITS.maxTitleChars, `pozycje[${i}].nazwa`);
    if (isErr(nazwa)) return invalid(nazwa.err, obj);
    const kto = checkOptStr(raw.kto, CHAT_CARD_LIMITS.maxIdChars, `pozycje[${i}].kto`);
    if (isErr(kto)) return invalid(kto.err, obj);
    const model = checkOptStr(raw.model, CHAT_CARD_LIMITS.maxLabelChars, `pozycje[${i}].model`);
    if (isErr(model)) return invalid(model.err, obj);
    if (raw.stan !== "gotowe" && raw.stan !== "trwa" && raw.stan !== "stoi") {
      return invalid(`pozycje[${i}].stan must be gotowe|trwa|stoi`, obj);
    }
    if (!Array.isArray(raw.kroki) || raw.kroki.length !== 2) {
      return invalid(`pozycje[${i}].kroki must be [done, total]`, obj);
    }
    const done = checkNum(raw.kroki[0], 0, CHAT_CARD_LIMITS.prace.maxSteps, `pozycje[${i}].kroki[0]`);
    if (isErr(done)) return invalid(done.err, obj);
    const total = checkNum(raw.kroki[1], 1, CHAT_CARD_LIMITS.prace.maxSteps, `pozycje[${i}].kroki[1]`);
    if (isErr(total)) return invalid(total.err, obj);
    const teraz = checkStr(raw.teraz, CHAT_CARD_LIMITS.maxShortTextChars, `pozycje[${i}].teraz`, { allowEmpty: true });
    if (isErr(teraz)) return invalid(teraz.err, obj);
    pozycje.push({
      nazwa,
      ...(kto ? { kto } : {}),
      ...(model ? { model } : {}),
      stan: raw.stan,
      kroki: [Math.min(Math.round(done), Math.round(total)), Math.round(total)],
      teraz,
    });
  }
  return {
    status: "ok",
    card: { karta: "prace", tytul, ...(tekst ? { tekst } : {}), ...(brak ? { brak } : {}), pozycje },
    empty: pozycje.length === 0,
  };
}

function parseWykres(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  const jednostka = checkOptStr(obj.jednostka, CHAT_CARD_LIMITS.wykres.maxUnitChars, "jednostka");
  if (isErr(jednostka)) return invalid(jednostka.err, obj);
  const opis = checkOptStr(obj.opis, CHAT_CARD_LIMITS.maxTitleChars, "opis");
  if (isErr(opis)) return invalid(opis.err, obj);
  if (!Array.isArray(obj.os) || obj.os.length > CHAT_CARD_LIMITS.wykres.maxPoints) {
    return invalid(`os must be an array of at most ${CHAT_CARD_LIMITS.wykres.maxPoints} labels`, obj);
  }
  const os: string[] = [];
  for (let i = 0; i < obj.os.length; i += 1) {
    const label = checkStr(obj.os[i], CHAT_CARD_LIMITS.maxLabelChars, `os[${i}]`);
    if (isErr(label)) return invalid(label.err, obj);
    os.push(label);
  }
  if (!Array.isArray(obj.serie) || obj.serie.length > CHAT_CARD_LIMITS.wykres.maxSeries) {
    return invalid(`serie must be an array of at most ${CHAT_CARD_LIMITS.wykres.maxSeries} series`, obj);
  }
  const serie: WykresSeries[] = [];
  for (let i = 0; i < obj.serie.length; i += 1) {
    const raw = obj.serie[i];
    if (!isPlainObject(raw)) return invalid(`serie[${i}] must be an object`, obj);
    const nazwa = checkStr(raw.nazwa, CHAT_CARD_LIMITS.maxLabelChars, `serie[${i}].nazwa`);
    if (isErr(nazwa)) return invalid(nazwa.err, obj);
    if (!Array.isArray(raw.v) || raw.v.length !== os.length) {
      return invalid(`serie[${i}].v length must match os length`, obj);
    }
    const v: number[] = [];
    for (let j = 0; j < raw.v.length; j += 1) {
      const n = checkNum(raw.v[j], -CHAT_CARD_LIMITS.maxNumberAbs, CHAT_CARD_LIMITS.maxNumberAbs, `serie[${i}].v[${j}]`);
      if (isErr(n)) return invalid(n.err, obj);
      v.push(n);
    }
    serie.push({ nazwa, v });
  }
  let uwaga: [number, string] | undefined;
  if (obj.uwaga !== undefined && obj.uwaga !== null) {
    if (!Array.isArray(obj.uwaga) || obj.uwaga.length !== 2) return invalid("uwaga must be [index, label]", obj);
    const idx = checkNum(obj.uwaga[0], 0, Math.max(0, os.length - 1), "uwaga[0]");
    if (isErr(idx)) return invalid(idx.err, obj);
    const label = checkStr(obj.uwaga[1], CHAT_CARD_LIMITS.maxLabelChars, "uwaga[1]");
    if (isErr(label)) return invalid(label.err, obj);
    uwaga = [Math.round(idx), label];
  }
  return {
    status: "ok",
    card: {
      karta: "wykres",
      tytul,
      ...(tekst ? { tekst } : {}),
      ...(brak ? { brak } : {}),
      ...(jednostka ? { jednostka } : {}),
      ...(opis ? { opis } : {}),
      os,
      serie,
      ...(uwaga ? { uwaga } : {}),
    },
    empty: os.length === 0 || serie.length === 0,
  };
}

function parseOs(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  const data = checkOptStr(obj.data, CHAT_CARD_LIMITS.maxLabelChars, "data");
  if (isErr(data)) return invalid(data.err, obj);
  const od = checkNum(obj.od, CHAT_CARD_LIMITS.os.minMinute, CHAT_CARD_LIMITS.os.maxMinute, "od");
  if (isErr(od)) return invalid(od.err, obj);
  const doMin = checkNum(obj.do, CHAT_CARD_LIMITS.os.minMinute, CHAT_CARD_LIMITS.os.maxMinute, "do");
  if (isErr(doMin)) return invalid(doMin.err, obj);
  if (doMin <= od) return invalid("do must be greater than od", obj);
  if (!Array.isArray(obj.pozycje) || obj.pozycje.length > CHAT_CARD_LIMITS.os.maxItems) {
    return invalid(`pozycje must be an array of at most ${CHAT_CARD_LIMITS.os.maxItems} items`, obj);
  }
  const pozycje: OsItem[] = [];
  for (let i = 0; i < obj.pozycje.length; i += 1) {
    const raw = obj.pozycje[i];
    if (!isPlainObject(raw)) return invalid(`pozycje[${i}] must be an object`, obj);
    const nazwa = checkStr(raw.nazwa, CHAT_CARD_LIMITS.maxLabelChars, `pozycje[${i}].nazwa`);
    if (isErr(nazwa)) return invalid(nazwa.err, obj);
    const itemOd = checkNum(raw.od, od, doMin, `pozycje[${i}].od`);
    if (isErr(itemOd)) return invalid(itemOd.err, obj);
    const itemDo = checkNum(raw.do, itemOd, doMin, `pozycje[${i}].do`);
    if (isErr(itemDo)) return invalid(itemDo.err, obj);
    if (raw.rodzaj !== "praca" && raw.rodzaj !== "czeka") {
      return invalid(`pozycje[${i}].rodzaj must be praca|czeka`, obj);
    }
    pozycje.push({ nazwa, od: itemOd, do: itemDo, rodzaj: raw.rodzaj });
  }
  return {
    status: "ok",
    card: {
      karta: "os",
      tytul,
      ...(tekst ? { tekst } : {}),
      ...(brak ? { brak } : {}),
      ...(data ? { data } : {}),
      od,
      do: doMin,
      pozycje,
    },
    empty: pozycje.length === 0,
  };
}

function parsePorownanie(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  const przed = checkStr(obj.przed, CHAT_CARD_LIMITS.porownanie.maxRefChars, "przed", { allowEmpty: true });
  if (isErr(przed)) return invalid(przed.err, obj);
  const po = checkStr(obj.po, CHAT_CARD_LIMITS.porownanie.maxRefChars, "po", { allowEmpty: true });
  if (isErr(po)) return invalid(po.err, obj);
  if (przed && !isSafeCardImageRef(przed)) return invalid("przed must be a safe project path or artifact reference", obj);
  if (po && !isSafeCardImageRef(po)) return invalid("po must be a safe project path or artifact reference", obj);
  if (!Array.isArray(obj.zmiany) || obj.zmiany.length > CHAT_CARD_LIMITS.porownanie.maxChanges) {
    return invalid(`zmiany must be an array of at most ${CHAT_CARD_LIMITS.porownanie.maxChanges} items`, obj);
  }
  const zmiany: string[] = [];
  for (let i = 0; i < obj.zmiany.length; i += 1) {
    const z = checkStr(obj.zmiany[i], CHAT_CARD_LIMITS.maxShortTextChars, `zmiany[${i}]`);
    if (isErr(z)) return invalid(z.err, obj);
    zmiany.push(z);
  }
  return {
    status: "ok",
    card: {
      karta: "porownanie",
      tytul,
      ...(tekst ? { tekst } : {}),
      ...(brak ? { brak } : {}),
      przed,
      po,
      zmiany,
    },
    empty: !przed || !po,
  };
}

function checkSchematChange(v: unknown, field: string): SchematChange | undefined | { err: string } {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string" && (SCHEMAT_CHANGES as readonly string[]).includes(v)) {
    return v as SchematChange;
  }
  return { err: `${field} must be nowy|zmieniony|usuniety` };
}

function isSafeRelativeFilePath(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > CHAT_CARD_LIMITS.porownanie.maxRefChars) return false;
  if (hasUnsafeCardText(trimmed)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || trimmed.startsWith("~")) return false;
  if (trimmed.includes("\\") || trimmed.includes("\0")) return false;
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === ".." || seg === "" || seg === ".")) return false;
  return /^[a-z0-9._/\- @[\]]+$/i.test(trimmed);
}

function parseSchemat(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  if (!Array.isArray(obj.wezly) || obj.wezly.length > CHAT_CARD_LIMITS.schemat.maxNodes) {
    return invalid(`wezly must be an array of at most ${CHAT_CARD_LIMITS.schemat.maxNodes} nodes`, obj);
  }
  let tryb: "plan" | undefined;
  if (obj.tryb !== undefined && obj.tryb !== null) {
    if (obj.tryb !== "plan") return invalid("tryb must be plan", obj);
    tryb = "plan";
  }
  let wersja: number | undefined;
  if (obj.wersja !== undefined && obj.wersja !== null) {
    const ver = checkNum(obj.wersja, 1, 999, "wersja");
    if (isErr(ver) || !Number.isInteger(ver)) return invalid("wersja must be an integer 1..999", obj);
    wersja = ver;
  }
  let artefaktId: string | undefined;
  if (obj.artefaktId !== undefined && obj.artefaktId !== null) {
    const aid = checkStr(obj.artefaktId, 120, "artefaktId");
    if (isErr(aid)) return invalid(aid.err, obj);
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(aid)) return invalid("artefaktId has invalid characters", obj);
    artefaktId = aid;
  }
  const nodeIds = new Set<string>();
  const wezly: SchematNode[] = [];
  for (let i = 0; i < obj.wezly.length; i += 1) {
    const raw = obj.wezly[i];
    if (!isPlainObject(raw)) return invalid(`wezly[${i}] must be an object`, obj);
    const id = checkStr(raw.id, CHAT_CARD_LIMITS.maxIdChars, `wezly[${i}].id`);
    if (isErr(id)) return invalid(id.err, obj);
    if (nodeIds.has(id)) return invalid(`duplicate node id: ${id}`, obj);
    nodeIds.add(id);
    const nazwa = checkStr(raw.nazwa, CHAT_CARD_LIMITS.maxLabelChars, `wezly[${i}].nazwa`);
    if (isErr(nazwa)) return invalid(nazwa.err, obj);
    const opis = checkStr(raw.opis, CHAT_CARD_LIMITS.maxShortTextChars, `wezly[${i}].opis`);
    if (isErr(opis)) return invalid(opis.err, obj);
    let ikona: SchematIcon | undefined;
    if (raw.ikona !== undefined && raw.ikona !== null) {
      if (typeof raw.ikona === "string" && (SCHEMAT_ICONS as readonly string[]).includes(raw.ikona)) {
        ikona = raw.ikona as SchematIcon;
      } else {
        return invalid(`wezly[${i}].ikona is unknown`, obj);
      }
    }
    const zmiana = checkSchematChange(raw.zmiana, `wezly[${i}].zmiana`);
    if (isErr(zmiana)) return invalid(zmiana.err, obj);
    let pliki: string[] | undefined;
    if (raw.pliki !== undefined && raw.pliki !== null) {
      if (!Array.isArray(raw.pliki) || raw.pliki.length > CHAT_CARD_LIMITS.schemat.maxFilesPerNode) {
        return invalid(`wezly[${i}].pliki must have at most ${CHAT_CARD_LIMITS.schemat.maxFilesPerNode} paths`, obj);
      }
      pliki = [];
      for (let f = 0; f < raw.pliki.length; f += 1) {
        const p = checkStr(raw.pliki[f], CHAT_CARD_LIMITS.porownanie.maxRefChars, `wezly[${i}].pliki[${f}]`);
        if (isErr(p)) return invalid(p.err, obj);
        if (!isSafeRelativeFilePath(p)) return invalid(`wezly[${i}].pliki[${f}] must be a safe relative path`, obj);
        pliki.push(p);
      }
    }
    wezly.push({
      id,
      nazwa,
      ...(ikona ? { ikona } : {}),
      opis,
      ...(zmiana ? { zmiana } : {}),
      ...(pliki && pliki.length ? { pliki } : {}),
    });
  }
  if (!Array.isArray(obj.linie) || obj.linie.length > CHAT_CARD_LIMITS.schemat.maxEdges) {
    return invalid(`linie must be an array of at most ${CHAT_CARD_LIMITS.schemat.maxEdges} edges`, obj);
  }
  const linie: SchematEdge[] = [];
  for (let i = 0; i < obj.linie.length; i += 1) {
    const raw = obj.linie[i];
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 4) {
      return invalid(`linie[${i}] must be [from, to, label?, change?]`, obj);
    }
    const from = checkStr(raw[0], CHAT_CARD_LIMITS.maxIdChars, `linie[${i}][0]`);
    if (isErr(from)) return invalid(from.err, obj);
    const to = checkStr(raw[1], CHAT_CARD_LIMITS.maxIdChars, `linie[${i}][1]`);
    if (isErr(to)) return invalid(to.err, obj);
    if (!nodeIds.has(from) || !nodeIds.has(to)) {
      return invalid(`linie[${i}] references unknown node`, obj);
    }
    const label = raw[2] !== undefined ? checkOptStr(raw[2], CHAT_CARD_LIMITS.maxLabelChars, `linie[${i}][2]`) : undefined;
    if (isErr(label)) return invalid(label.err, obj);
    const edgeChange = raw[3] !== undefined ? checkSchematChange(raw[3], `linie[${i}][3]`) : undefined;
    if (isErr(edgeChange)) return invalid(edgeChange.err, obj);
    if (edgeChange) linie.push([from, to, label ?? "", edgeChange]);
    else if (label) linie.push([from, to, label]);
    else linie.push([from, to]);
  }
  let powrot: [string, string, string] | undefined;
  if (obj.powrot !== undefined && obj.powrot !== null) {
    if (!Array.isArray(obj.powrot) || obj.powrot.length !== 3) {
      return invalid("powrot must be [from, to, label]", obj);
    }
    const from = checkStr(obj.powrot[0], CHAT_CARD_LIMITS.maxIdChars, "powrot[0]");
    if (isErr(from)) return invalid(from.err, obj);
    const to = checkStr(obj.powrot[1], CHAT_CARD_LIMITS.maxIdChars, "powrot[1]");
    if (isErr(to)) return invalid(to.err, obj);
    if (!nodeIds.has(from) || !nodeIds.has(to)) {
      return invalid("powrot references unknown node", obj);
    }
    const label = checkStr(obj.powrot[2], CHAT_CARD_LIMITS.maxLabelChars, "powrot[2]");
    if (isErr(label)) return invalid(label.err, obj);
    powrot = [from, to, label];
  }
  let pytania: PlanPytanie[] | undefined;
  if (obj.pytania !== undefined && obj.pytania !== null) {
    if (!Array.isArray(obj.pytania) || obj.pytania.length > CHAT_CARD_LIMITS.schemat.maxQuestions) {
      return invalid(`pytania must have at most ${CHAT_CARD_LIMITS.schemat.maxQuestions} items`, obj);
    }
    const seenQ = new Set<string>();
    pytania = [];
    for (let i = 0; i < obj.pytania.length; i += 1) {
      const raw = obj.pytania[i];
      if (!isPlainObject(raw)) return invalid(`pytania[${i}] must be an object`, obj);
      const id = checkStr(raw.id, CHAT_CARD_LIMITS.maxIdChars, `pytania[${i}].id`);
      if (isErr(id)) return invalid(id.err, obj);
      if (seenQ.has(id)) return invalid(`duplicate pytanie id: ${id}`, obj);
      seenQ.add(id);
      const gdzie = checkStr(raw.gdzie, CHAT_CARD_LIMITS.maxTitleChars, `pytania[${i}].gdzie`);
      if (isErr(gdzie)) return invalid(gdzie.err, obj);
      const pytanie = checkStr(raw.pytanie, CHAT_CARD_LIMITS.maxShortTextChars, `pytania[${i}].pytanie`);
      if (isErr(pytanie)) return invalid(pytanie.err, obj);
      const krotko = checkOptStr(raw.krotko, CHAT_CARD_LIMITS.maxTitleChars, `pytania[${i}].krotko`);
      if (isErr(krotko)) return invalid(krotko.err, obj);
      if (!Array.isArray(raw.opcje) || raw.opcje.length < 1 || raw.opcje.length > CHAT_CARD_LIMITS.sprawy.maxOptions) {
        return invalid(`pytania[${i}].opcje must have 1..${CHAT_CARD_LIMITS.sprawy.maxOptions} options`, obj);
      }
      const opcje: string[] = [];
      for (let j = 0; j < raw.opcje.length; j += 1) {
        const opt = checkStr(raw.opcje[j], CHAT_CARD_LIMITS.sprawy.maxOptionChars, `pytania[${i}].opcje[${j}]`);
        if (isErr(opt)) return invalid(opt.err, obj);
        opcje.push(opt);
      }
      const polecane = checkOptStr(raw.polecane, CHAT_CARD_LIMITS.sprawy.maxOptionChars, `pytania[${i}].polecane`);
      if (isErr(polecane)) return invalid(polecane.err, obj);
      if (polecane && !opcje.includes(polecane)) {
        return invalid(`pytania[${i}].polecane must match one of opcje`, obj);
      }
      const powod = checkOptStr(raw.powod, CHAT_CARD_LIMITS.schemat.maxReasonChars, `pytania[${i}].powod`);
      if (isErr(powod)) return invalid(powod.err, obj);
      pytania.push({
        id,
        gdzie,
        pytanie,
        ...(krotko ? { krotko } : {}),
        opcje,
        ...(polecane ? { polecane } : {}),
        ...(powod ? { powod } : {}),
      });
    }
  }
  return {
    status: "ok",
    card: {
      karta: "schemat",
      tytul,
      ...(tekst ? { tekst } : {}),
      ...(brak ? { brak } : {}),
      ...(tryb ? { tryb } : {}),
      ...(wersja !== undefined ? { wersja } : {}),
      ...(artefaktId ? { artefaktId } : {}),
      wezly,
      linie,
      ...(powrot ? { powrot } : {}),
      ...(pytania && pytania.length ? { pytania } : {}),
    },
    empty: wezly.length === 0,
  };
}

function parseRysunek(obj: Record<string, unknown>, tytul: string, tekst?: string, brak?: string): ChatCardParseResult {
  const w = checkNum(obj.w, CHAT_CARD_LIMITS.rysunek.minSize, CHAT_CARD_LIMITS.rysunek.maxSize, "w");
  if (isErr(w)) return invalid(w.err, obj);
  const h = checkNum(obj.h, CHAT_CARD_LIMITS.rysunek.minSize, CHAT_CARD_LIMITS.rysunek.maxSize, "h");
  if (isErr(h)) return invalid(h.err, obj);
  const opis = checkStr(obj.opis, CHAT_CARD_LIMITS.maxShortTextChars, "opis");
  if (isErr(opis)) return invalid(opis.err, obj);
  if (!Array.isArray(obj.kreski) || obj.kreski.length > CHAT_CARD_LIMITS.rysunek.maxStrokes) {
    return invalid(`kreski must be an array of at most ${CHAT_CARD_LIMITS.rysunek.maxStrokes} strokes`, obj);
  }
  const margin = 60;
  const maxX = w + margin;
  const maxY = h + margin;
  const kreski: RysunekStroke[] = [];
  for (let i = 0; i < obj.kreski.length; i += 1) {
    const raw = obj.kreski[i];
    if (!Array.isArray(raw) || raw.length < 4) return invalid(`kreski[${i}] is malformed`, obj);
    const kind = raw[0];
    if (kind === "l" || kind === "s" || kind === "m") {
      if (raw.length !== 5) return invalid(`kreski[${i}] (${kind}) must have 4 coordinates`, obj);
      const x1 = checkNum(raw[1], -margin, maxX, `kreski[${i}][1]`);
      const y1 = checkNum(raw[2], -margin, maxY, `kreski[${i}][2]`);
      const x2 = checkNum(raw[3], -margin, maxX, `kreski[${i}][3]`);
      const y2 = checkNum(raw[4], -margin, maxY, `kreski[${i}][4]`);
      if (isErr(x1)) return invalid(x1.err, obj);
      if (isErr(y1)) return invalid(y1.err, obj);
      if (isErr(x2)) return invalid(x2.err, obj);
      if (isErr(y2)) return invalid(y2.err, obj);
      kreski.push([kind, x1, y1, x2, y2]);
    } else if (kind === "p") {
      const coords = raw.slice(1);
      if (coords.length < 4 || coords.length % 2 !== 0 || coords.length > CHAT_CARD_LIMITS.rysunek.maxPolylinePoints * 2) {
        return invalid(`kreski[${i}] (p) must have an even number of coordinates (4..${CHAT_CARD_LIMITS.rysunek.maxPolylinePoints * 2})`, obj);
      }
      const nums: number[] = [];
      for (let j = 0; j < coords.length; j += 1) {
        const bound = j % 2 === 0 ? maxX : maxY;
        const n = checkNum(coords[j], -margin, bound, `kreski[${i}][${j + 1}]`);
        if (isErr(n)) return invalid(n.err, obj);
        nums.push(n);
      }
      kreski.push(["p", ...nums]);
    } else if (kind === "o") {
      if (raw.length !== 4) return invalid(`kreski[${i}] (o) must be [o, cx, cy, r]`, obj);
      const cx = checkNum(raw[1], -margin, maxX, `kreski[${i}][1]`);
      const cy = checkNum(raw[2], -margin, maxY, `kreski[${i}][2]`);
      const r = checkNum(raw[3], 1, Math.max(w, h), `kreski[${i}][3]`);
      if (isErr(cx)) return invalid(cx.err, obj);
      if (isErr(cy)) return invalid(cy.err, obj);
      if (isErr(r)) return invalid(r.err, obj);
      kreski.push(["o", cx, cy, r]);
    } else if (kind === "t") {
      if (raw.length < 4 || raw.length > 5) return invalid(`kreski[${i}] (t) must be [t, x, y, text, align?]`, obj);
      const x = checkNum(raw[1], -margin, maxX, `kreski[${i}][1]`);
      const y = checkNum(raw[2], -margin, maxY, `kreski[${i}][2]`);
      const label = checkStr(raw[3], CHAT_CARD_LIMITS.maxLabelChars, `kreski[${i}][3]`);
      if (isErr(x)) return invalid(x.err, obj);
      if (isErr(y)) return invalid(y.err, obj);
      if (isErr(label)) return invalid(label.err, obj);
      let align: RysunekAlign | undefined;
      if (raw[4] !== undefined) {
        if (raw[4] !== "start" && raw[4] !== "middle" && raw[4] !== "end") {
          return invalid(`kreski[${i}][4] align must be start|middle|end`, obj);
        }
        align = raw[4];
      }
      kreski.push(align ? ["t", x, y, label, align] : ["t", x, y, label]);
    } else {
      return invalid(`kreski[${i}] unknown stroke kind`, obj);
    }
  }
  return {
    status: "ok",
    card: {
      karta: "rysunek",
      tytul,
      ...(tekst ? { tekst } : {}),
      ...(brak ? { brak } : {}),
      w,
      h,
      opis,
      kreski,
    },
    empty: kreski.length === 0,
  };
}

/** Parses and strictly validates the body of a `desk-karta` fenced block. */
export function parseChatCard(raw: string): ChatCardParseResult {
  const trimmed = raw.trim();
  if (!trimmed) return invalid("empty card block", undefined, raw);
  if (trimmed.length > CHAT_CARD_LIMITS.maxJsonChars) {
    return invalid(`card exceeds ${CHAT_CARD_LIMITS.maxJsonChars} characters`, undefined, trimmed);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return invalid("invalid JSON", undefined, trimmed);
  }
  if (!isPlainObject(parsed)) return invalid("card payload must be a JSON object", undefined, trimmed);
  const kind = parsed.karta;
  if (typeof kind !== "string" || !(CHAT_CARD_KINDS as readonly string[]).includes(kind)) {
    return invalid("unknown card kind", parsed, trimmed);
  }
  const tytul = checkStr(parsed.tytul, CHAT_CARD_LIMITS.maxTitleChars, "tytul");
  if (isErr(tytul)) return invalid(tytul.err, parsed, trimmed);
  const tekst = checkOptStr(parsed.tekst, CHAT_CARD_LIMITS.maxTextFallbackChars, "tekst");
  if (isErr(tekst)) return invalid(tekst.err, parsed, trimmed);
  const brak = checkOptStr(parsed.brak, CHAT_CARD_LIMITS.maxShortTextChars, "brak");
  if (isErr(brak)) return invalid(brak.err, parsed, trimmed);

  switch (kind as ChatCardKind) {
    case "sprawy":
      return parseSprawy(parsed, tytul, tekst || undefined, brak || undefined);
    case "prace":
      return parsePrace(parsed, tytul, tekst || undefined, brak || undefined);
    case "wykres":
      return parseWykres(parsed, tytul, tekst || undefined, brak || undefined);
    case "os":
      return parseOs(parsed, tytul, tekst || undefined, brak || undefined);
    case "porownanie":
      return parsePorownanie(parsed, tytul, tekst || undefined, brak || undefined);
    case "schemat":
      return parseSchemat(parsed, tytul, tekst || undefined, brak || undefined);
    case "rysunek":
      return parseRysunek(parsed, tytul, tekst || undefined, brak || undefined);
  }
}

const FENCE_BLOCK_RE = new RegExp(
  "(?:^|\\n)[ \\t]{0,3}(`{3,}|~{3,})[ \\t]*" + CHAT_CARD_FENCE + "[^\\n]*\\n([\\s\\S]*?)\\n[ \\t]{0,3}\\1[ \\t]*(?=\\n|$)",
  "g",
);

/** Replaces `desk-karta` blocks with plain-text fallback for older clients and terminals. */
export function stripChatCardsForPlainText(markdown: string, locale: CardLocale = "pl"): string {
  if (!markdown.includes(CHAT_CARD_FENCE)) return markdown;
  return markdown.replace(FENCE_BLOCK_RE, (full, _fence: string, body: string) => {
    const prefix = full.startsWith("\n") ? "\n" : "";
    const parsed = parseChatCard(body);
    if (parsed.status === "ok") {
      const text = parsed.card.tekst?.trim() || formatCardFallbackText(parsed.card, locale);
      return `${prefix}${text}`;
    }
    return `${prefix}${parsed.fallbackText}`;
  });
}

/**
 * Helper to detect if a markdown response ends inside an unclosed `desk-karta` fence while streaming.
 * Used to show the "rysuje się" skeleton without flicker instead of dumping partial JSON.
 */
export function hasUnclosedCardFence(markdown: string): boolean {
  const lines = markdown.split("\n");
  let openFenceChar = "";
  let openFenceLen = 0;
  let inCard = false;
  for (const line of lines) {
    if (openFenceChar) {
      const closeRe = new RegExp(`^[ \\t]{0,3}${openFenceChar}{${openFenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        openFenceChar = "";
        openFenceLen = 0;
        inCard = false;
      }
      continue;
    }
    const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/.exec(line);
    if (m) {
      openFenceChar = m[1]![0]!;
      openFenceLen = m[1]!.length;
      inCard = m[2] === CHAT_CARD_FENCE;
    }
  }
  return inCard;
}

export function cardDisplayText(card: ChatCard, locale: CardLocale = "pl"): string {
  return card.tekst?.trim() || formatCardFallbackText(card, locale);
}
