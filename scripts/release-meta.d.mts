export function resolveReleaseMeta(input: {
  manifestVersion: string;
  ref?: string;
  refName?: string;
}): { version: string; prerelease: boolean };

export function extractChangelogSection(
  markdown: string,
  version: string,
): string | null;
