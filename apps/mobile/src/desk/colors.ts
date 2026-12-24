/** The two themes of the phone, with the values that Desk has on the computer: Obsydian and Papier (`index.css`). */
export type LookId = 'obsidian' | 'light';

const OBSIDIAN = {
  /** Behind everything; the screen and its bars; the inside of a conversation. */
  stage: '#0A0A0B', bg: '#121214', canvas: '#0E0E10',
  card: '#17171A', raised: '#1E1E22',
  line: 'rgba(255,255,255,0.07)', edge: 'rgba(255,255,255,0.12)',
  text: '#ECECEE', muted: '#A1A1AA', subtle: '#82828C',
  accent: '#8EA3C4', tint: 'rgba(142,163,196,0.17)', demo: 'rgba(142,163,196,0.12)',
  /** The one main thing to do on a screen. */
  cta: '#ECECEE', ink: '#0A0A0B',
  waiting: '#D6A54A', waitingTint: 'rgba(214,165,74,0.11)', waitingEdge: 'rgba(214,165,74,0.32)', waitingLine: 'rgba(214,165,74,0.55)', waitingRing: 'rgba(214,165,74,0.22)',
  done: '#5BB98C', doneTint: 'rgba(91,185,140,0.13)', doneEdge: 'rgba(91,185,140,0.32)',
  minus: '#E07A76', minusTint: 'rgba(224,122,118,0.13)', minusEdge: 'rgba(224,122,118,0.32)',
  /** An empty part of a meter; what the user wrote; the field for writing. */
  track: '#1E1E22', mine: '#1E1E22', field: '#1E1E22',
  scrim: 'rgba(0,0,0,0.55)',
  /** The surfaces of a conversation, which has no frames: the page, a card, a thing inside of it, a second button; what the user wrote. */
  p0: '#17171A', p1: '#242428', p2: '#2E2E32', p3: '#3D3D41', said: '#404653',
  /** Green, red and the accent as small letters on those surfaces. */
  plusText: '#8ECBAE', minusText: '#E4A2A0', accentText: '#AFBDD3',
};

const PAPER: typeof OBSIDIAN = {
  stage: '#EDEDEF', bg: '#F1F1F3', canvas: '#F7F7F8',
  card: '#FFFFFF', raised: '#F4F4F6',
  line: 'rgba(0,0,0,0.08)', edge: 'rgba(0,0,0,0.15)',
  text: '#111113', muted: '#55555F', subtle: '#6C6C76',
  accent: '#3E5C9A', tint: 'rgba(62,92,154,0.17)', demo: 'rgba(62,92,154,0.12)',
  cta: '#111113', ink: '#FFFFFF',
  waiting: '#A16207', waitingTint: 'rgba(161,98,7,0.11)', waitingEdge: 'rgba(161,98,7,0.32)', waitingLine: 'rgba(161,98,7,0.55)', waitingRing: 'rgba(161,98,7,0.22)',
  done: '#2F855A', doneTint: 'rgba(47,133,90,0.13)', doneEdge: 'rgba(47,133,90,0.32)',
  minus: '#C53030', minusTint: 'rgba(197,48,48,0.13)', minusEdge: 'rgba(197,48,48,0.32)',
  track: '#E2E2E6', mine: '#FFFFFF', field: '#FFFFFF',
  scrim: 'rgba(17,17,19,0.35)',
  p0: '#FFFFFF', p1: '#F3F3F3', p2: '#E7E7E7', p3: '#DBDBDC', said: '#E0E5EF',
  plusText: '#255C41', minusText: '#862526', accentText: '#2E426B',
};

export const LOOKS: Record<LookId, typeof OBSIDIAN> = { obsidian: OBSIDIAN, light: PAPER };

/** A terminal is dark in both themes, like on the computer. */
export const TERMINAL = { bg: '#060709', text: '#D4D4D8' };

let now: LookId = 'obsidian';

/** `ThemeProvider` calls it before it draws its children, so everything under it has the colours of one theme. */
export function setColors(look: LookId) { now = look; }

/** The colours of the theme that is on. Read while drawing, never when a file loads. */
export const C = Object.defineProperties({}, Object.fromEntries(
  Object.keys(OBSIDIAN).map((name) => [name, { enumerable: true, get: () => LOOKS[now][name as keyof typeof OBSIDIAN] }]),
)) as Readonly<typeof OBSIDIAN>;

/** A style sheet with colours in it: made once for each theme. */
export function themed<T extends object>(make: () => T): T {
  const made: Partial<Record<LookId, T>> = {};
  return new Proxy({} as T, { get: (_, name) => (made[now] ??= make())[name as keyof T] });
}
