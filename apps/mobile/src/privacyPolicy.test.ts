import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyPolicies, verifyPolicy } from '../../../scripts/verify-privacy-policy.mjs';
import { policyUrl, PRIVACY_POLICY } from './privacyPolicy';

const root = resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const site = (pages: Record<string, string>, more = {}) => async (url: string) => ({
  ok: url in pages, status: url in pages ? 200 : 404, headers: { get: () => 'text/html; charset=utf-8' }, text: async () => pages[url], ...more,
});
const GOOD = { [PRIVACY_POLICY.pl]: '<h1>Polityka prywatności</h1><p>Desk [1]</p>', [PRIVACY_POLICY.en]: '<h1>Privacy policy</h1>' };

describe('the privacy policy', () => {
  it('has a public address in each language of the app', () => {
    expect([policyUrl('pl'), policyUrl('en')]).toEqual([PRIVACY_POLICY.pl, PRIVACY_POLICY.en]);
    for (const url of Object.values(PRIVACY_POLICY)) expect(new URL(url).protocol).toBe('https:');
    expect(PRIVACY_POLICY.pl).not.toBe(PRIVACY_POLICY.en);
  });

  it('is online and finished before a build for Google Play', async () => {
    await expect(verifyPolicies(PRIVACY_POLICY, site(GOOD))).resolves.toBeUndefined();
    await expect(verifyPolicies(PRIVACY_POLICY, site({}))).rejects.toThrow('answers 404');
    await expect(verifyPolicies({ pl: 'http://example.com' }, site(GOOD))).rejects.toThrow('not an https address');
    await expect(verifyPolicies(PRIVACY_POLICY, site(GOOD, { headers: { get: () => 'application/pdf' } }))).rejects.toThrow('not a web page');
    // The site answers an address it does not have with its first page.
    expect(() => verifyPolicy('en', '<title>Desk</title><script>"privacy policy"</script>')).toThrow('no "Privacy policy"');
  });

  it('is not finished until the site fills in the controller, who is not named in the repository', () => {
    const [pl, en] = ['pl', 'en'].map((lang) => read(`docs/play-store/privacy-policy.${lang}.md`));
    expect(() => verifyPolicy('pl', pl)).toThrow('[NAZWA ADMINISTRATORA]');
    expect(() => verifyPolicy('en', en)).toThrow('[NAME OF THE CONTROLLER]');
    const filled = (text: string) => text.replace(/\[(NAZWA ADMINISTRATORA|NAME OF THE CONTROLLER|E-MAIL KONTAKTOWY|CONTACT E-MAIL)\]/g, 'Example');
    expect(() => verifyPolicy('pl', filled(pl))).not.toThrow();
    expect(() => verifyPolicy('en', filled(en))).not.toThrow();
  });

  it('is checked before Gradle and before the private key', () => {
    const script = read('scripts/release-mobile.sh');
    const play = script.slice(script.indexOf('\nplay() {')).split('\n}')[0];
    expect(play).toContain('verify-privacy-policy.mjs');
    expect(play.indexOf('verify-privacy-policy.mjs')).toBeLessThan(play.indexOf('find-generic-password'));
    expect(play.indexOf('verify-privacy-policy.mjs')).toBeLessThan(play.indexOf('./gradlew'));
  });
});
