import { describe, expect, it } from 'vitest';
import { fileName, picturePage, pathOf, pictureOf } from './pictures';

describe('a picture from the computer', () => {
  it('is put together from its pieces', async () => {
    const text = 'abcdefgh';
    const asked: number[] = [];
    const got = await pictureOf(async (offset) => { asked.push(offset); return { data: text.slice(offset, offset + 3), next: offset + 3 < text.length ? offset + 3 : null, size: text.length }; });
    expect([got, asked]).toEqual([text, [0, 3, 6]]);
  });

  it('is refused when it changed on the way, does not go on or is far too large', async () => {
    const pieces = (...all: { next: number | null; size: number }[]) => pictureOf(async () => ({ data: 'a', ...all.shift()! }));
    await expect(pieces({ next: 1, size: 2 }, { next: null, size: 3 })).rejects.toThrow();
    await expect(pieces({ next: 0, size: 2 })).rejects.toThrow();
    await expect(pieces({ next: 1, size: 99_000_000 })).rejects.toThrow();
  });

  it('is found also when its place is written as an address', () => {
    expect(['file:///a/zdj%C4%99cie%201.png', 'file://localhost/a.png', 'shots/a.png', '/a/100%.png'].map(pathOf)).toEqual(['/a/zdjęcie 1.png', '/a.png', 'shots/a.png', '/a/100%.png']);
  });

  it('stands alone on its page, which can load nothing', () => {
    expect(picturePage('/9j+A==', '#000')).toContain('src="data:image/jpeg;base64,/9j+A=="');
    expect(picturePage('"><script>', '#000')).not.toContain('script>');
    expect(picturePage('', '#000')).toContain("default-src 'none'");
  });

  it('gets a name that every phone takes', () => {
    expect(['Koszyk na telefonie.png', '../../a:b', '', '…'].map(fileName)).toEqual(['Koszyk na telefonie.jpg', 'a b.jpg', 'Desk.jpg', 'Desk.jpg']);
  });
});
