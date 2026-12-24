import type { PhoneUsage } from '@desk2/protocol';
import { deciding } from './chatLogic';
import { renewed } from './ListScreens';
import type { Words } from './words';

/**
 * What an account has left, in one line, where an account is chosen. `bad`: a conversation cannot work on it now, because
 * it is signed out or a limit that decides is full.
 */
export function accountState(w: Words, a: PhoneUsage, now: number, locale: string): { note: string; bad: boolean } {
  if (a.problem === 'signedOut') return { note: w.usageProblems.signedOut, bad: true };
  const limits = (a.all ?? a.windows).map((v) => {
    const group = v.group === 'Claude and GPT' ? w.claudeGpt : v.group;
    const span = v.label === '5h' ? w.hours5 : v.label === '7d' ? w.week : v.label;
    return `${[group, span].filter(Boolean).join(' ')} ${Math.min(100, Math.max(0, Math.round(v.usedPercent)))}%`;
  }).join(' · ');
  const full = deciding(a.windows).filter((v) => v.usedPercent >= 99.5 && v.resetsAt * 1000 > now);
  if (full.length) {
    // The account works again once the last of its full limits is renewed.
    const back = renewed(Math.max(...full.map((v) => v.resetsAt * 1000)), now, w, locale);
    return { note: `${[w.usedUp, back].filter(Boolean).join(', ')}\n${limits}`, bad: true };
  }
  const why = a.api ? w.apiNoLimit : w.usageProblems[a.problem ?? ''] ?? '';
  return { note: [limits, why].filter(Boolean).join('. ') || w.noReading, bad: false };
}
