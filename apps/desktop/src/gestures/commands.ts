// Polecenia głosowe (docs/GESTY.md v2, F). Szybka ścieżka: najczęstsze polecenia wykonuje od razu parser,
// bez czekania na model. Wszystko, czego parser nie zna, idzie do agenta desk (warstwa 2, Haiku).
export type Direction = 'lewo' | 'prawo' | 'gore' | 'dol' | 'srodek';
export type DeskCard = 'claude' | 'write';
export type WindowOp = 'minimize' | 'fullscreen';
export type Action =
  | { type: 'wake' | 'sleep' | 'send-draft' | 'clear' | 'overview' | 'back' | 'click' | 'double' | 'right-click'
      | 'undo' | 'enter' | 'escape' | 'calibrate' | 'tune' | 'yes' | 'no' | 'close-all' | 'unknown' }
  | { type: 'open'; app: DeskCard }
  | { type: 'app'; name: string }
  | { type: 'close' }
  | { type: 'window'; op: WindowOp }
  | { type: 'move'; direction: Direction }
  | { type: 'scale'; factor: number }
  | { type: 'scroll'; dir: 'up' | 'down' }
  | { type: 'write' | 'preview' | 'mic'; enabled: boolean }
  | { type: 'transcription'; op: 'start' | 'stop' | 'pause' | 'resume' }
  | { type: 'type' | 'send' | 'draft' | 'agent'; text: string };

export const normalize = (text: string) => text.toLowerCase().replace(/ł/g, 'l').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const CLAUDE = ['claude', 'klod', 'klaud', 'kloud', 'cloud'];
const deskCard = (t: string): DeskCard | undefined =>
  CLAUDE.includes(t) || t === 'claude code' ? 'claude' : /^(pisanie|pisz|pisanie w powietrzu)$/.test(t) ? 'write' : undefined;
const after = (raw: string, re: RegExp) => raw.trim().match(re)?.[1]?.trim().replace(/[.!?…]+$/u, '').trim() ?? '';

export function parseCommand(raw: string, claudeOpen = false): Action {
  const text = raw.trim();
  const t = normalize(text);
  if (!t) return { type: 'unknown' };
  const addressed = text.match(/^(?:claude|klod|klaud|kloud|cloud)(?=[\s,:.!?—–-]|$)[\s,:.!?—–-]*(.*)$/isu);
  if (addressed && normalize(addressed[1])) return { type: 'send', text: addressed[1].trim() };

  if (/^(hej )?desk$/.test(t)) return { type: 'wake' };
  // Agent dostaje tylko zdania skierowane do desk ("desk, napisz nowego maila"): mowa z telewizora
  // albo rozmowa obok nie może sterować Makiem.
  const toDesk = text.match(/^(?:hej\s+)?(?:desk|desku|dzesk)(?=[\s,:.!?—–-])[\s,:.!?—–-]+(.+)$/isu);
  if (toDesk && normalize(toDesk[1])) {
    const inner = parseCommand(toDesk[1], claudeOpen);
    return inner.type === 'unknown' || inner.type === 'draft' ? { type: 'agent', text: toDesk[1].trim() } : inner;
  }
  if (/^(spij|zamknij desk|pa pa|papa|stop)$/.test(t)) return { type: 'sleep' };
  if (t === 'pokaz kamere' || t === 'ukryj kamere') return { type: 'preview', enabled: t === 'pokaz kamere' };
  if (/^(ci+i+|cisza|sluchaj)$/.test(t)) return { type: 'mic', enabled: t === 'sluchaj' };
  if (/^(tak|potwierdzam|zgoda)$/.test(t)) return { type: 'yes' };
  if (/^(nie|anuluj)$/.test(t)) return { type: 'no' };
  if (/^(przeglad|pokaz okna|wszystkie okna)$/.test(t)) return { type: 'overview' };
  if (/^(wroc|powrot)$/.test(t)) return { type: 'back' };
  if (/^(kalibracja|kalibruj|kalibracja wzroku)$/.test(t)) return { type: 'calibrate' };
  if (/^naucz (dlon|reke|gesty|gestow)$/.test(t)) return { type: 'tune' };
  if (/^zamknij (wszystko|wszystkie(?: karty)?|karty)$/.test(t)) return { type: 'close-all' };
  if (/^zamknij( okno| to)?$/.test(t)) return { type: 'close' };
  if (/^(zminimalizuj|minimalizuj|schowaj)( okno| to)?$/.test(t)) return { type: 'window', op: 'minimize' };
  if (/^(pelny ekran|na caly ekran|pelen ekran)$/.test(t)) return { type: 'window', op: 'fullscreen' };
  const move = t.match(/^(?:przesun(?: okno)?(?: w| na)? |na |w )(lewo|prawo|gore|dol|srodek)$/);
  if (move) return { type: 'move', direction: move[1] as Direction };
  if (/^(powieksz|pomniejsz)( okno| karte| to)?$/.test(t)) return { type: 'scale', factor: t.startsWith('powieksz') ? 1.25 : 0.8 };
  const scroll = t.match(/^(?:przewin|przewijaj|scroll)(?: w| na)? (dol|gore)$/);
  if (scroll) return { type: 'scroll', dir: scroll[1] === 'dol' ? 'down' : 'up' };
  if (/^(kliknij dwa razy|dwuklik|podwojne klikniecie)$/.test(t)) return { type: 'double' };
  if (/^(prawy klik|kliknij prawym|menu)$/.test(t)) return { type: 'right-click' };
  if (/^(kliknij|klik|kliknij tu|kliknij to)$/.test(t)) return { type: 'click' };
  if (/^(cofnij|cofnij to)$/.test(t)) return { type: 'undo' };
  if (/^(enter|zatwierdz pole)$/.test(t)) return { type: 'enter' };
  if (/^(escape|esc|wyjdz)$/.test(t)) return { type: 'escape' };
  if (/^(koniec pisania|przestan pisac|wylacz pisanie)$/.test(t)) return { type: 'write', enabled: false };
  if (/^(pisz|pisanie|tryb pisania|wlacz pisanie)$/.test(t)) return { type: 'write', enabled: true };
  if (/^(transkrypcja|zacznij transkrypcje|rozpocznij transkrypcje|start transkrypcji|wlacz transkrypcje|spisuj rozmowe|transcribe|start transcription)$/.test(t)) return { type: 'transcription', op: 'start' };
  if (/^(koniec transkrypcji|zakoncz transkrypcje|zatrzymaj transkrypcje|stop transkrypcji|wylacz transkrypcje|stop transcription)$/.test(t)) return { type: 'transcription', op: 'stop' };
  if (/^(pauza transkrypcji|wstrzymaj transkrypcje|pause transcription)$/.test(t)) return { type: 'transcription', op: 'pause' };
  if (/^(wznow transkrypcje|resume transcription)$/.test(t)) return { type: 'transcription', op: 'resume' };
  if (/^(wyslij|wykonaj|zatwierdz)( szkic)?$/.test(t)) return { type: 'send-draft' };
  if (/^(wyczysc|skasuj)( szkic)?$/.test(t)) return { type: 'clear' };

  const typed = after(text, /^(?:wpisz|napisz tutaj|wpisz tutaj)[\s,:–—-]+(.+)$/isu);
  if (typed) return { type: 'type', text: typed };
  const card = deskCard(t);
  if (card) return { type: 'open', app: card };
  const open = t.match(/^(?:otworz|uruchom|wlacz|odpal|pokaz) (.+)$/);
  if (open) {
    const c = deskCard(open[1]);
    if (c) return { type: 'open', app: c };
    const name = after(text, /^\S+\s+(.+)$/su);
    if (name && open[1].split(' ').length <= 4) return { type: 'app', name };
  }
  if (claudeOpen) return { type: 'draft', text };
  return { type: 'unknown' };
}
