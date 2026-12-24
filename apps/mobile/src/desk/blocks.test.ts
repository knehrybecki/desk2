import { describe, expect, it } from 'vitest';
import { blocks, plain, spans } from './blocks';
import { languageName, languageOf, MOST_LINES, tokens } from './highlight';

describe('text of an agent', () => {
  it('knows headings, lists, code and tables, and leaves the rest alone', () => {
    expect(blocks('# Tytuł\n\nTekst\ndalej\n- raz\n  - dwa\n1. trzy\n```ts\nconst a = 1;\n\n# nie tytuł\n```\n| a | b |\n|---|---|\n| 1 | 2 |')).toEqual([
      { kind: 'head', level: 1, text: 'Tytuł' }, { kind: 'text', text: 'Tekst\ndalej' }, { kind: 'item', mark: '•', depth: 0, text: 'raz' }, { kind: 'item', mark: '•', depth: 1, text: 'dwa' },
      { kind: 'item', mark: '1.', depth: 0, text: 'trzy' }, { kind: 'code', lang: 'ts', text: 'const a = 1;\n\n# nie tytuł' }, { kind: 'table', rows: [['a', 'b'], ['1', '2']] },
    ]);
  });
  it('shows code whose end has not come yet, and a table that is still being written', () => {
    expect(blocks('```\nbez końca')).toEqual([{ kind: 'code', lang: '', text: 'bez końca' }]);
    expect(blocks('| a | b |')).toEqual([{ kind: 'text', text: '| a | b |' }]);
    expect(blocks('| a | b |\n|---|---|')).toEqual([{ kind: 'table', rows: [['a', 'b']] }]);
  });
  it('keeps a line that belongs to a cell, and rows of any length', () => {
    expect(blocks('| a | b |\n|:--|--:|\n| x \\| y | |\n| z |')).toEqual([{ kind: 'table', rows: [['a', 'b'], ['x | y', ''], ['z']] }]);
  });
  it('knows a quote of several lines and a picture', () => {
    expect(blocks('> raz\n> > dwa\npo\n\n![Koszyk](/tmp/a.png)')).toEqual([{ kind: 'quote', text: 'raz\ndwa' }, { kind: 'text', text: 'po' }, { kind: 'image', alt: 'Koszyk', src: '/tmp/a.png' }]);
  });
  it('opens only web links', () => {
    expect(spans('**Ważne** `kod` [strona](https://a.pl) [zły](javascript:x) https://b.pl/x.')).toEqual([
      { text: 'Ważne', bold: true }, { text: ' ' }, { text: 'kod', code: true }, { text: ' ' }, { text: 'strona', link: 'https://a.pl' }, { text: ' ' },
      { text: 'zły', code: true }, { text: ' ' }, { text: 'https://b.pl/x', link: 'https://b.pl/x' }, { text: '.' },
    ]);
    expect(spans('![plik](file:///etc/passwd)')).toEqual([{ text: 'plik', code: true }]);
  });
  it('knows italic, struck out and marks inside of marks, but not the lines of a name', () => {
    expect(spans('*raz* _dwa_ ~~trzy~~ **tak `x`**')).toEqual([
      { text: 'raz', italic: true }, { text: ' ' }, { text: 'dwa', italic: true }, { text: ' ' }, { text: 'trzy', strike: true }, { text: ' ' }, { text: 'tak ', bold: true }, { text: 'x', code: true, bold: true },
    ]);
    for (const text of ['moja_nazwa_pliku', '__init__', '2 * 3 * 4', 'a*b*c']) expect(spans(text)).toEqual([{ text }]);
    expect(plain('**Rabat** w [suma.ts](https://a.pl)')).toBe('Rabat w suma.ts');
  });
});

describe('colours of code', () => {
  const inks = (code: string, lang: string) => tokens(code, lang).filter((t) => t.ink).map((t) => [t.text.trim(), t.ink]);
  it('loses no letter and marks the words of the language', () => {
    const code = 'const a = `x${1}`; // hej\nreturn "b";';
    expect(tokens(code, 'ts').map((t) => t.text).join('')).toBe(code);
    expect(inks(code, 'ts')).toEqual(expect.arrayContaining([['const', 'key'], ['// hej', 'comment'], ['"b"', 'string']]));
    expect(inks('- raz\n+ dwa', 'diff')).toEqual([['- raz', 'minus'], ['+ dwa', 'plus']]);
  });
  it('leaves an unknown language and long code in one colour', () => {
    expect(tokens('const a', 'cobol')).toEqual([{ text: 'const a' }]);
    expect(tokens('const a', '')).toEqual([{ text: 'const a' }]);
    expect(tokens('const a\n'.repeat(MOST_LINES + 1), 'ts')).toHaveLength(1);
  });
  it('names the language for people and finds it by the name of a file', () => {
    expect([languageName('ts'), languageName('cobol')]).toEqual(['TypeScript', 'cobol']);
    expect([languageOf('/a/Koszyk.tsx'), languageOf('/a/plik.xyz'), languageOf('Makefile')]).toEqual(['tsx', '', '']);
  });
});
