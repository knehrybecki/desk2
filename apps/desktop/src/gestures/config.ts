export const CFG = {
  POINT_EXT: 1.16, CURL_EXT: 1.06,
  SCREEN_DEG: 19, SOLO_SCREEN_DEG: 15, WRIST_WEIGHT: 0.22,
  GAZE_JUMP_PX: 320, GAZE_JUMP_MS: 300,
  WAKE_HOLD_MS: 600,
  SLEEP_AFTER_MS: 8000,
  FIST_HOLD_MS: 1000, WAVE_MS: 1000, WAVE_SWING: 0.065, SPREAD: 0.15,
  TRIGGER_ON: 0.29, TRIGGER_OFF: 0.44, TRIGGER_MS: 55,
  PINCH_LOOKBACK_MS: 130, DOUBLE_MS: 350, RIGHT_MS: 600,
  DRAG_PX: 32, DRAG_MS: 120, SCROLL_PPS: 1100, SCROLL_DEAD_DEG: 10,
  PINCH_ON: 0.30,
  PINCH_OFF: 0.45,
  RELEASE_MS: 90,
  OPEN_EXT: 1.18,
  DOCK_EDGE: 0.045,
  DOCK_TAU: 0.8,
  ICON: 58,
  HAND_MIN_PX: 150, DIAG: false,
  SPEAK: false,
  HAND_LOST_MS: 250,
  LIPS_WINDOW_MS: 300,
  LIPS_VARIANCE: 0.0007,
  LIPS_INTERVAL_MS: 1000 / 15,
  HIT_RECTS_INTERVAL_MS: 100,
};

export const APPS = {
  claude: { name: 'Claude Code', icon: '✦', color: '#d97757', words: ['claude', 'klod', 'klaud', 'kloud', 'cloud', 'kod'], w: 440 },
  write: { name: 'Pisanie w powietrzu', icon: '✐', color: '#ffd24a', words: ['pisz'], w: 285 },
  notes: { name: 'Notatki', icon: '✎', color: '#ffd24a', words: ['notatki', 'notatnik', 'notes'], w: 340 },
  music: { name: 'Muzyka', icon: '♫', color: '#1ed760', words: ['muzyka', 'muzyke', 'spotify', 'odtwarzacz'], w: 340 },
  clock: { name: 'Zegar i pogoda', icon: '◔', color: '#7cc4ff', words: ['zegar', 'pogoda', 'pogode', 'czas'], w: 340 },
  files: { name: 'Pliki demo', icon: '▤', color: '#c9cdd6', words: ['pliki', 'foldery', 'folder'], w: 340 },
};

export type AppId = keyof typeof APPS;
