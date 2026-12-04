// localStorage wrappers for settings, name lists and recent PINs.

import { DEFAULT_SETTINGS, HARD_BOT_LIMIT, type AppSettings } from '../types';

const SETTINGS_KEY = 'quizforge.settings.v1';
const NAMES_KEY = 'quizforge.names.v1';
const PINS_KEY = 'quizforge.pins.v1';
const RELAY_MIGRATED_KEY = 'quizforge.relayDefault.v1';

function num(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** Merge stored settings with defaults, discarding malformed or out-of-range values. */
function sanitize(parsed: Partial<AppSettings>): AppSettings {
  return {
    corsProxy: typeof parsed.corsProxy === 'string' ? parsed.corsProxy : DEFAULT_SETTINGS.corsProxy,
    defaultJoinDelayMin: num(
      parsed.defaultJoinDelayMin,
      DEFAULT_SETTINGS.defaultJoinDelayMin,
      0,
      60_000,
    ),
    defaultJoinDelayMax: num(
      parsed.defaultJoinDelayMax,
      DEFAULT_SETTINGS.defaultJoinDelayMax,
      0,
      60_000,
    ),
    defaultAnswerDelayMin: num(
      parsed.defaultAnswerDelayMin,
      DEFAULT_SETTINGS.defaultAnswerDelayMin,
      0,
      60_000,
    ),
    defaultAnswerDelayMax: num(
      parsed.defaultAnswerDelayMax,
      DEFAULT_SETTINGS.defaultAnswerDelayMax,
      0,
      60_000,
    ),
    maxBots: num(parsed.maxBots, DEFAULT_SETTINGS.maxBots, 1, HARD_BOT_LIMIT),
    packetLogging:
      typeof parsed.packetLogging === 'boolean'
        ? parsed.packetLogging
        : DEFAULT_SETTINGS.packetLogging,
    notifications:
      typeof parsed.notifications === 'boolean'
        ? parsed.notifications
        : DEFAULT_SETTINGS.notifications,
  };
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const merged = sanitize(JSON.parse(raw) as Partial<AppSettings>);
    // One-time migration: builds before the baked relay stored corsProxy ''.
    // Adopt the built-in relay once; a later explicit clear stays cleared.
    if (!localStorage.getItem(RELAY_MIGRATED_KEY)) {
      if (DEFAULT_SETTINGS.corsProxy && !merged.corsProxy.trim()) {
        merged.corsProxy = DEFAULT_SETTINGS.corsProxy;
      }
      localStorage.setItem(RELAY_MIGRATED_KEY, '1');
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable — non-fatal */
  }
}

export function loadNames(): string {
  try {
    return localStorage.getItem(NAMES_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveNames(text: string): void {
  try {
    localStorage.setItem(NAMES_KEY, text);
  } catch {
    /* non-fatal */
  }
}

export interface RecentPin {
  platform: string;
  pin: string;
  at: number;
}

export function loadRecentPins(): RecentPin[] {
  try {
    const raw = localStorage.getItem(PINS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentPin[];
    return Array.isArray(parsed)
      ? parsed
          .filter(
            (p): p is RecentPin =>
              !!p && typeof p.platform === 'string' && typeof p.pin === 'string',
          )
          .slice(0, 30)
      : [];
  } catch {
    return [];
  }
}

export function pushRecentPin(platform: string, pin: string): RecentPin[] {
  if (!pin) return loadRecentPins();
  const next = [
    { platform, pin, at: Date.now() },
    ...loadRecentPins().filter((p) => !(p.platform === platform && p.pin === pin)),
  ].slice(0, 30);
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(next));
  } catch {
    /* non-fatal */
  }
  return next;
}
