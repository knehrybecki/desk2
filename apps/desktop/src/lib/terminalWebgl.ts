export interface WebglAddonLike {
  onContextLoss(cb: () => void): { dispose(): void };
  dispose(): void;
}

/**
 * Loads the WebGL renderer. Context loss disposes the addon so xterm falls
 * back to its canvas/DOM renderer; the caller can attach again to recover.
 */
export function attachWebglRenderer<T extends WebglAddonLike>(
  term: { loadAddon(addon: T): void },
  Addon: new () => T,
  onLost?: () => void,
): T | null {
  try {
    const addon = new Addon();
    addon.onContextLoss(() => {
      try {
        addon.dispose();
      } catch {
        /* already gone */
      }
      onLost?.();
    });
    term.loadAddon(addon);
    return addon;
  } catch {
    return null;
  }
}
