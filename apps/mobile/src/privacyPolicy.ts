/**
 * Where the privacy policy is read. Google Play wants a public page, not a PDF. `scripts/verify-privacy-policy.mjs`
 * reads these addresses, and a build for Google Play stops until both pages are there with a finished text.
 */
export const PRIVACY_POLICY = {
  pl: 'https://hejdesk.pages.dev/prywatnosc/',
  en: 'https://hejdesk.pages.dev/en/privacy/',
};

export const policyUrl = (locale: string): string => (locale === 'en' ? PRIVACY_POLICY.en : PRIVACY_POLICY.pl);
