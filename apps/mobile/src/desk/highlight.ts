import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

const LANGUAGES = { bash, css, diff, go, java, javascript, json, kotlin, php, python, rust, sql, swift, typescript, xml, yaml };
for (const [name, language] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, language);

/** Few on purpose: a phone shows a short piece of code, not an editor. */
export type Ink = 'key' | 'string' | 'comment' | 'plus' | 'minus';
export interface Token { text: string; ink?: Ink }
interface Node { scope?: string; children: (Node | string)[] }

const INKS: [RegExp, Ink][] = [
  [/^(keyword|built_in|literal|number|type|tag|name|attr|selector|meta)/, 'key'], [/^(string|regexp|symbol)/, 'string'], [/^(comment|quote|doctag)/, 'comment'], [/^addition/, 'plus'], [/^deletion/, 'minus'],
];
const inkOf = (scope: string | undefined, before?: Ink) => (scope && INKS.find(([names]) => names.test(scope))?.[1]) || (scope === 'subst' ? undefined : before);

/** Longer code stays in one colour: a phone would stop for a moment to read it. */
export const MOST_LINES = 500;
const MOST_CHARS = 30_000;

/** How the language is called by people; what the agent wrote, when it is not known here. */
export const languageName = (lang: string) => hljs.getLanguage(lang)?.name ?? lang;

/** The language of a file by the end of its name; empty: not known. */
export function languageOf(path: string): string {
  const end = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? '';
  return hljs.getLanguage(end) ? end : '';
}

export function tokens(code: string, lang: string): Token[] {
  const whole = [{ text: code }];
  if (!lang || !hljs.getLanguage(lang) || code.length > MOST_CHARS || code.split('\n').length > MOST_LINES) return whole;
  try {
    const { _emitter, errorRaised } = hljs.highlight(code, { language: lang, ignoreIllegals: true });
    const root = (_emitter as unknown as { rootNode?: Node }).rootNode;
    if (errorRaised || !root) return whole;
    const out: Token[] = [];
    const walk = (node: Node, ink?: Ink) => {
      for (const child of node.children) {
        if (typeof child !== 'string') { walk(child, inkOf(child.scope, ink)); continue; }
        const last = out[out.length - 1];
        if (last && last.ink === ink) last.text += child;
        else out.push({ text: child, ...(ink && { ink }) });
      }
    };
    walk(root);
    return out;
  } catch {
    return whole;
  }
}
