import { useCallback, useState } from "react";

/** Sessions that are being closed: off the screen at once, and back when closing fails. */
export function useClosingSlugs() {
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  const whileClosing = useCallback(async (slug: string, close: () => Promise<void>) => {
    setClosing((prev) => new Set(prev).add(slug));
    try {
      await close();
    } finally {
      setClosing((prev) => new Set([...prev].filter((item) => item !== slug)));
    }
  }, []);
  return { closing, whileClosing };
}
