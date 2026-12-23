import * as SecureStore from 'expo-secure-store';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Appearance } from 'react-native';
import { setColors, type LookId } from './desk/colors';

/** The letters of Desk on the computer. The files are built into the app (`expo-font` in app.json), under one name for all weights. */
export const FONTS = { sans: 'Inter', mono: 'JetBrains Mono' };

const KEY = 'desk2.theme';

interface ThemeContextValue {
  look: LookId;
  setLook: (look: LookId) => void;
  reducedMotion: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [look, setLook] = useState<LookId>('obsidian');
  const [reducedMotion, setReducedMotion] = useState(false);
  setColors(look);

  useEffect(() => {
    let active = true;
    SecureStore.getItemAsync(KEY).then((v) => { if (active && v === 'light') setLook(v); }).catch(() => {});
    AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (active) setReducedMotion(v); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReducedMotion);
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  // The questions, the keyboard and the pickers of the phone itself follow the theme of Desk.
  useEffect(() => { Appearance.setColorScheme(look === 'light' ? 'light' : 'dark'); }, [look]);

  const value = useMemo<ThemeContextValue>(() => ({
    look,
    setLook: (next) => {
      setLook(next);
      SecureStore.setItemAsync(KEY, next).catch(() => {});
    },
    reducedMotion,
  }), [look, reducedMotion]);

  return React.createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
