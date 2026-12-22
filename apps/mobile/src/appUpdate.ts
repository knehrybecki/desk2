/** Where this build came from; scripts/release-mobile.sh writes it in. Each place has its own way to update. */
export type Channel = 'apk' | 'play' | 'testflight';
export interface NewVersion { version: string; url: string }

const REPO = 'knehrybecki/desk2';
const DOWNLOADS = `https://github.com/${REPO}/releases/download/`;

export function channelOf(mark: string | undefined, os: string): Channel {
  if (os === 'ios') return 'testflight';
  return mark === 'play' ? 'play' : 'apk';
}

/** The store app, then a web page for a phone that does not have it. */
export function storeLinks(channel: 'play' | 'testflight'): [string, string] {
  return channel === 'play'
    ? ['market://details?id=app.desk2.mobile', 'https://play.google.com/store/apps/details?id=app.desk2.mobile']
    : ['itms-beta://', 'https://apps.apple.com/app/testflight/id899247664'];
}

const numbers = (version: string) => version.split('.').map(Number);
function newer(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] > y[at];
}

interface Release { tag_name: string; draft: boolean; assets: { name: string; browser_download_url: string }[] }

/** Phone releases are always prereleases on GitHub, so "latest" there is the desktop app and cannot be used. */
export function newestApk(releases: Release[]): NewVersion | null {
  let best: NewVersion | null = null;
  for (const { tag_name, draft, assets } of releases) {
    const version = /^mobile-v(\d+\.\d+\.\d+)$/.exec(tag_name)?.[1];
    const url = assets.find((a) => a.name === `desk-${version}-android.apk`)?.browser_download_url;
    if (draft || !version || !url?.startsWith(DOWNLOADS)) continue;
    if (!best || newer(version, best.version)) best = { version, url };
  }
  return best;
}

type Get = (url: string) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** The newer APK, or null when this one is the newest. Throws when GitHub did not answer. */
export async function checkUpdate(current: string, get: Get = fetch): Promise<NewVersion | null> {
  const answer = await get(`https://api.github.com/repos/${REPO}/releases?per_page=100`);
  if (!answer.ok) throw new Error(`GitHub ${answer.status}`);
  const releases = await answer.json();
  if (!Array.isArray(releases)) throw new Error('GitHub: no list of releases');
  const found = newestApk(releases as Release[]);
  return found && newer(found.version, current) ? found : null;
}
