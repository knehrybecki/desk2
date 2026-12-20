import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import type { AvatarId, PlatformStyle } from './types';

/**
 * Calm theme tokens copied verbatim from desk-proto.css ("12 app themes (calm)")
 * and Telefon.dc.html.
 */
export type ThemeId =
  | 'obsidian'
  | 'zorza'
  | 'zachod'
  | 'glebia'
  | 'neon'
  | 'tokyo'
  | 'las'
  | 'grafit'
  | 'light'
  | 'mgla'
  | 'sakura'
  | 'kontrast';

export interface ThemeTokens {
  id: ThemeId;
  labelPl: string;
  labelEn: string;
  isLight: boolean;
  stage: string;
  canvas: string;
  rail: string;
  elevated: string;
  elevated2: string;
  hairline: string;
  hairlineStrong: string;
  fg: string;
  fgMuted: string;
  fgSubtle: string;
  accent: string;
  accent2: string;
  accentSoft: string;
  accentLine: string;
  focusRing: string;
  ctaBg: string;
  ctaFg: string;
  emerald: string;
  amber: string;
  rose: string;
  agentClaude: string;
  agentClaudeMark: string;
  agentCodex: string;
  agentGrok: string;
  terminalBg: string;
  terminalFg: string;
  diffAddBg: string;
  diffRemoveBg: string;
  qrBg: string;
  qrFg: string;
}

const SHARED_DARK = {
  isLight: false,
  agentClaude: '#FB923C',
  agentClaudeMark: '#D97757',
  agentGrok: '#A78BFA',
  terminalBg: '#060709',
  terminalFg: '#D4D4D8',
  diffAddBg: 'rgba(16,185,129,0.10)',
  diffRemoveBg: 'rgba(244,63,94,0.10)',
  emerald: '#5BB98C',
  amber: '#D6A54A',
  rose: '#E07A76',
};

const SHARED_LIGHT = {
  isLight: true,
  agentClaude: '#C2410C',
  agentClaudeMark: '#D97757',
  agentGrok: '#7C3AED',
  terminalBg: '#060709',
  terminalFg: '#D4D4D8',
  diffAddBg: 'rgba(16,185,129,0.10)',
  diffRemoveBg: 'rgba(244,63,94,0.10)',
  emerald: '#2F855A',
  amber: '#A16207',
  rose: '#C53030',
};

export const THEMES: Record<ThemeId, ThemeTokens> = {
  obsidian: {
    ...SHARED_DARK,
    id: 'obsidian',
    labelPl: 'Obsydian',
    labelEn: 'Obsidian',
    stage: '#0A0A0B',
    canvas: '#0E0E10',
    rail: '#121214',
    elevated: '#17171A',
    elevated2: '#1E1E22',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#ECECEE',
    fgMuted: '#A1A1AA',
    fgSubtle: '#71717A',
    accent: '#8EA3C4',
    accent2: '#8EA3C4',
    accentSoft: 'rgba(142,163,196,0.12)',
    accentLine: 'rgba(142,163,196,0.32)',
    focusRing: '#8EA3C4',
    ctaBg: '#ECECEE',
    ctaFg: '#0A0A0B',
    agentCodex: '#A1A1AA',
    qrBg: '#ECECEE',
    qrFg: '#0A0A0B',
  },
  zorza: {
    ...SHARED_DARK,
    id: 'zorza',
    labelPl: 'Zorza',
    labelEn: 'Aurora',
    stage: '#090B10',
    canvas: '#0D1016',
    rail: '#11151C',
    elevated: '#161B23',
    elevated2: '#1C222C',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#E8EBF0',
    fgMuted: '#9BA3B0',
    fgSubtle: '#6B7380',
    accent: '#7F9CCF',
    accent2: '#7F9CCF',
    accentSoft: 'rgba(127,156,207,0.12)',
    accentLine: 'rgba(127,156,207,0.32)',
    focusRing: '#7F9CCF',
    ctaBg: '#E8EBF0',
    ctaFg: '#090B10',
    agentCodex: '#9BA3B0',
    qrBg: '#E8EBF0',
    qrFg: '#090B10',
  },
  zachod: {
    ...SHARED_DARK,
    id: 'zachod',
    labelPl: 'Zachód',
    labelEn: 'Dusk',
    stage: '#0C0A09',
    canvas: '#110F0D',
    rail: '#151311',
    elevated: '#1B1816',
    elevated2: '#221F1C',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#EEEAE6',
    fgMuted: '#A8A29E',
    fgSubtle: '#78716C',
    accent: '#C2A06C',
    accent2: '#C2A06C',
    accentSoft: 'rgba(194,160,108,0.12)',
    accentLine: 'rgba(194,160,108,0.32)',
    focusRing: '#C2A06C',
    ctaBg: '#EEEAE6',
    ctaFg: '#0C0A09',
    agentCodex: '#A8A29E',
    qrBg: '#EEEAE6',
    qrFg: '#0C0A09',
  },
  glebia: {
    ...SHARED_DARK,
    id: 'glebia',
    labelPl: 'Głębia',
    labelEn: 'Depth',
    stage: '#0A0D12',
    canvas: '#0E121A',
    rail: '#121722',
    elevated: '#171D29',
    elevated2: '#1D2432',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#E6EAF2',
    fgMuted: '#9AA4B6',
    fgSubtle: '#6A7487',
    accent: '#7090D0',
    accent2: '#7090D0',
    accentSoft: 'rgba(112,144,208,0.12)',
    accentLine: 'rgba(112,144,208,0.32)',
    focusRing: '#7090D0',
    ctaBg: '#E6EAF2',
    ctaFg: '#0A0D12',
    agentCodex: '#9AA4B6',
    qrBg: '#E6EAF2',
    qrFg: '#0A0D12',
  },
  neon: {
    ...SHARED_DARK,
    id: 'neon',
    labelPl: 'Łupek',
    labelEn: 'Slate',
    stage: '#0B0C0E',
    canvas: '#101215',
    rail: '#14171B',
    elevated: '#1A1D22',
    elevated2: '#20242A',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#E9ECEF',
    fgMuted: '#A0A7B0',
    fgSubtle: '#6E757E',
    accent: '#8CAEB5',
    accent2: '#8CAEB5',
    accentSoft: 'rgba(140,174,181,0.12)',
    accentLine: 'rgba(140,174,181,0.32)',
    focusRing: '#8CAEB5',
    ctaBg: '#E9ECEF',
    ctaFg: '#0B0C0E',
    agentCodex: '#A0A7B0',
    qrBg: '#E9ECEF',
    qrFg: '#0B0C0E',
  },
  tokyo: {
    ...SHARED_DARK,
    id: 'tokyo',
    labelPl: 'Tokyo',
    labelEn: 'Tokyo',
    stage: '#0C0C12',
    canvas: '#101018',
    rail: '#14141E',
    elevated: '#191A25',
    elevated2: '#1F202D',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#E8E8F0',
    fgMuted: '#A0A0B4',
    fgSubtle: '#6E6E84',
    accent: '#8C8ED4',
    accent2: '#8C8ED4',
    accentSoft: 'rgba(140,142,212,0.12)',
    accentLine: 'rgba(140,142,212,0.32)',
    focusRing: '#8C8ED4',
    ctaBg: '#E8E8F0',
    ctaFg: '#0C0C12',
    agentCodex: '#A0A0B4',
    qrBg: '#E8E8F0',
    qrFg: '#0C0C12',
  },
  las: {
    ...SHARED_DARK,
    id: 'las',
    labelPl: 'Las',
    labelEn: 'Forest',
    stage: '#0A0C0B',
    canvas: '#0E110F',
    rail: '#121614',
    elevated: '#171C19',
    elevated2: '#1D231F',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#E7ECE8',
    fgMuted: '#9CA8A0',
    fgSubtle: '#6C786F',
    accent: '#88AE97',
    accent2: '#88AE97',
    accentSoft: 'rgba(136,174,151,0.12)',
    accentLine: 'rgba(136,174,151,0.32)',
    focusRing: '#88AE97',
    ctaBg: '#E7ECE8',
    ctaFg: '#0A0C0B',
    agentCodex: '#9CA8A0',
    qrBg: '#E7ECE8',
    qrFg: '#0A0C0B',
  },
  grafit: {
    ...SHARED_DARK,
    id: 'grafit',
    labelPl: 'Grafit',
    labelEn: 'Graphite',
    stage: '#0B0B0B',
    canvas: '#101010',
    rail: '#141414',
    elevated: '#191919',
    elevated2: '#202020',
    hairline: 'rgba(255,255,255,0.07)',
    hairlineStrong: 'rgba(255,255,255,0.12)',
    fg: '#EDEDED',
    fgMuted: '#A3A3A3',
    fgSubtle: '#737373',
    accent: '#C8C8C8',
    accent2: '#C8C8C8',
    accentSoft: 'rgba(200,200,200,0.12)',
    accentLine: 'rgba(200,200,200,0.32)',
    focusRing: '#C8C8C8',
    ctaBg: '#EDEDED',
    ctaFg: '#0B0B0B',
    agentCodex: '#A3A3A3',
    qrBg: '#EDEDED',
    qrFg: '#0B0B0B',
  },
  light: {
    ...SHARED_LIGHT,
    id: 'light',
    labelPl: 'Jasny',
    labelEn: 'Light',
    stage: '#EDEDEF',
    canvas: '#F7F7F8',
    rail: '#F1F1F3',
    elevated: '#FFFFFF',
    elevated2: '#F4F4F6',
    hairline: 'rgba(0,0,0,0.08)',
    hairlineStrong: 'rgba(0,0,0,0.15)',
    fg: '#111113',
    fgMuted: '#55555F',
    fgSubtle: '#80808A',
    accent: '#3E5C9A',
    accent2: '#3E5C9A',
    accentSoft: 'rgba(62,92,154,0.12)',
    accentLine: 'rgba(62,92,154,0.32)',
    focusRing: '#3E5C9A',
    ctaBg: '#111113',
    ctaFg: '#FFFFFF',
    agentCodex: '#55555F',
    qrBg: '#FFFFFF',
    qrFg: '#111113',
  },
  mgla: {
    ...SHARED_LIGHT,
    id: 'mgla',
    labelPl: 'Mgła',
    labelEn: 'Mist',
    stage: '#E6E9ED',
    canvas: '#F2F4F7',
    rail: '#ECEFF3',
    elevated: '#FBFCFD',
    elevated2: '#EEF1F5',
    hairline: 'rgba(0,0,0,0.08)',
    hairlineStrong: 'rgba(0,0,0,0.15)',
    fg: '#0F1419',
    fgMuted: '#4F5A66',
    fgSubtle: '#7A8591',
    accent: '#45689E',
    accent2: '#45689E',
    accentSoft: 'rgba(69,104,158,0.12)',
    accentLine: 'rgba(69,104,158,0.32)',
    focusRing: '#45689E',
    ctaBg: '#0F1419',
    ctaFg: '#FFFFFF',
    agentCodex: '#4F5A66',
    qrBg: '#FBFCFD',
    qrFg: '#0F1419',
  },
  sakura: {
    ...SHARED_LIGHT,
    id: 'sakura',
    labelPl: 'Sakura',
    labelEn: 'Sakura',
    stage: '#EDE9E3',
    canvas: '#F7F4EF',
    rail: '#F1EDE7',
    elevated: '#FFFDFA',
    elevated2: '#F3EFE9',
    hairline: 'rgba(0,0,0,0.08)',
    hairlineStrong: 'rgba(0,0,0,0.15)',
    fg: '#1A1714',
    fgMuted: '#5C554D',
    fgSubtle: '#877F76',
    accent: '#86663A',
    accent2: '#86663A',
    accentSoft: 'rgba(134,102,58,0.12)',
    accentLine: 'rgba(134,102,58,0.32)',
    focusRing: '#86663A',
    ctaBg: '#1A1714',
    ctaFg: '#FFFFFF',
    agentCodex: '#5C554D',
    qrBg: '#FFFDFA',
    qrFg: '#1A1714',
  },
  kontrast: {
    ...SHARED_DARK,
    id: 'kontrast',
    labelPl: 'Kontrast',
    labelEn: 'Contrast',
    stage: '#000000',
    canvas: '#000000',
    rail: '#0A0A0A',
    elevated: '#111111',
    elevated2: '#1A1A1A',
    hairline: 'rgba(255,255,255,0.22)',
    hairlineStrong: 'rgba(255,255,255,0.4)',
    fg: '#FFFFFF',
    fgMuted: '#D4D4D4',
    fgSubtle: '#A3A3A3',
    accent: '#FFD60A',
    accent2: '#FFD60A',
    accentSoft: 'rgba(255,214,10,0.12)',
    accentLine: 'rgba(255,214,10,0.32)',
    focusRing: '#FFD60A',
    ctaBg: '#FFFFFF',
    ctaFg: '#000000',
    emerald: '#4ADE80',
    amber: '#FFD60A',
    rose: '#FF6B6B',
    agentCodex: '#D4D4D4',
    qrBg: '#FFFFFF',
    qrFg: '#000000',
  },
};

export const THEME_ORDER: ThemeId[] = [
  'obsidian',
  'tokyo',
  'grafit',
  'glebia',
  'las',
  'zachod',
  'light',
  'mgla',
  'sakura',
  'kontrast',
];

export const FONTS = {
  sans: Platform.select({
    ios: 'System',
    android: 'sans-serif',
    default: 'System',
  }),
  mono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'monospace',
  }),
};

export const SPACING = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 10,
  xl: 12,
  bodyPad: 14,
  cardPad: 14,
  sectionGap: 18,
  xxl: 20,
  xxxl: 24,
} as const;

export const RADII = {
  xs: 5,
  sm: 6,
  key: 7,
  md: 8,
  lg: 10,
  iconTile: 11,
  xl: 12,
  toast: 13,
  card: 14,
  banner: 16,
  qrStage: 16,
  qrWrap: 18,
  bubble: 18,
  sheetAndroid: 20,
  composer: 22,
  sheetIos: 24,
  pill: 9999,
} as const;

export const AVATAR_SIZES = {
  xs: { size: 18, radius: 5 },
  sm: { size: 24, radius: 7 },
  md: { size: 36, radius: 10 },
  lg: { size: 64, radius: 18 },
  xl: { size: 96, radius: 26 },
} as const;

/** Exact dot-blob avatar palettes from desk-proto.css */
export interface DotBotPalette {
  bg: string;
  body: string;
  eye: string;
  blinkDelayMs: number;
}

export const DOT_BOT_PALETTES: Partial<Record<AvatarId, DotBotPalette>> = {
  'bot-crm': { bg: '#FAF0E7', body: '#E3794A', eye: '#26221F', blinkDelayMs: 700 },
  'bot-blob-orange': { bg: '#FAF0E7', body: '#E3794A', eye: '#26221F', blinkDelayMs: 700 },
  'bot-pr': { bg: '#EDF0F5', body: '#5A8BB3', eye: '#26221F', blinkDelayMs: 1800 },
  'bot-blob-blue': { bg: '#EDF0F5', body: '#5A8BB3', eye: '#26221F', blinkDelayMs: 1800 },
  'bot-fix': { bg: '#EEF3ED', body: '#699B74', eye: '#26221F', blinkDelayMs: 2600 },
  'bot-blob-green': { bg: '#EEF3ED', body: '#699B74', eye: '#26221F', blinkDelayMs: 2600 },
  'bot-morning': { bg: '#F9EDF1', body: '#DC768C', eye: '#26221F', blinkDelayMs: 500 },
  'bot-blob-pink': { bg: '#F9EDF1', body: '#DC768C', eye: '#26221F', blinkDelayMs: 500 },
  'bot-sec': { bg: '#EFECF5', body: '#8878A5', eye: '#26221F', blinkDelayMs: 3600 },
  'bot-blob-violet': { bg: '#EFECF5', body: '#8878A5', eye: '#26221F', blinkDelayMs: 3600 },
  'bot-blob-teal': { bg: '#EAF4F2', body: '#4E9C96', eye: '#26221F', blinkDelayMs: 0 },
  'bot-blob-yellow': { bg: '#FAF4E4', body: '#D9A93F', eye: '#26221F', blinkDelayMs: 2300 },
  'bot-blob-grey': { bg: '#F0F1F2', body: '#8C8F96', eye: '#26221F', blinkDelayMs: 1100 },
};

export function withAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  if (color.startsWith('#')) {
    const raw = color.slice(1);
    const hex =
      raw.length === 3
        ? raw
            .split('')
            .map((ch) => ch + ch)
            .join('')
        : raw;
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r},${g},${b},${clamped})`;
    }
  }
  return color;
}

interface ThemeContextValue {
  themeId: ThemeId;
  setThemeId: (id: ThemeId) => void;
  theme: ThemeTokens;
  platformStyle: PlatformStyle;
  setPlatformStyle: (p: PlatformStyle) => void;
  reducedMotion: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [themeId, setThemeId] = useState<ThemeId>('obsidian');
  const [platformStyle, setPlatformStyle] = useState<PlatformStyle>(
    Platform.OS === 'android' ? 'android' : 'ios'
  );
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((val) => {
        if (active) setReducedMotion(val);
      })
      .catch(() => {});

    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (val) => {
      setReducedMotion(val);
    });

    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      themeId,
      setThemeId,
      theme: THEMES[themeId],
      platformStyle,
      setPlatformStyle,
      reducedMotion,
    }),
    [themeId, platformStyle, reducedMotion]
  );

  return React.createElement(ThemeContext.Provider, { value }, children);
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
