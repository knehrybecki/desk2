import { describe, expect, it, vi } from 'vitest';
import { pageOf, staysInside, TooLarge } from './mockupPage';

const cut = (text: string, piece: number) => vi.fn(async (_id: string, _version: number, offset: number) => ({
  data: text.slice(offset, offset + piece), next: offset + piece < text.length ? offset + piece : null, size: text.length,
}));

describe('the page of a mockup', () => {
  it('is put together from its pieces, and a version is read once', async () => {
    const read = cut('<p>Zażółć</p>', 4);
    expect(await pageOf(read, 'a', 1, 100)).toBe('<p>Zażółć</p>');
    expect(read.mock.calls.map((c) => c[2])).toEqual([0, 4, 8, 12]);
    await pageOf(read, 'a', 1, 100);
    expect(read).toHaveBeenCalledTimes(4);
    await pageOf(read, 'a', 2, 100);
    expect(read).toHaveBeenCalledTimes(8);
  });

  it('stops after the first piece when it is too large, or when nobody looks', async () => {
    const large = cut('x'.repeat(50), 10);
    await expect(pageOf(large, 'b', 1, 40)).rejects.toBeInstanceOf(TooLarge);
    expect(large).toHaveBeenCalledTimes(1);
    const left = cut('x'.repeat(50), 10);
    await pageOf(left, 'c', 1, 100, () => false);
    expect(left).toHaveBeenCalledTimes(1);
    // What was left half way is not kept.
    expect(await pageOf(left, 'c', 1, 100)).toHaveLength(50);
  });

  it('does not ask forever when the computer goes in circles', async () => {
    await expect(pageOf(async () => ({ data: 'x', next: 0, size: 5 }), 'd', 1, 100)).rejects.toThrow();
  });

  it('leads nowhere', () => {
    expect(['about:blank', 'about:blank#top', 'about:srcdoc'].every(staysInside)).toBe(true);
    expect(['https://example.com', 'desk://pair/x', 'file:///etc/hosts', 'about:blankx', 'javascript:alert(1)', 'tel:1', 'intent://x'].some(staysInside)).toBe(false);
  });
});
