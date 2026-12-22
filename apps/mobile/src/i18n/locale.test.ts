import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectDeviceLocale } from './index';

vi.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => {} }));

const phone = (locale: unknown) =>
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function () { return { resolvedOptions: () => ({ locale }) }; } as never);

describe('the language of the phone app', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([['pl', 'pl'], ['pl-PL', 'pl'], ['PL_pl', 'pl'], ['en-US', 'en'], ['de-DE', 'en'], ['plt-MG', 'en'], ['', 'en'], [undefined, 'en']])('%s gives %s', (locale, expected) => {
    phone(locale);
    expect(detectDeviceLocale()).toBe(expected);
  });

  it('is English when the phone does not tell', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => { throw new Error('no Intl'); });
    expect(detectDeviceLocale()).toBe('en');
  });
});
