// Shared domain types for every platform and panel.

export type PlatformId =
  | 'kahoot'
  | 'blooket'
  | 'quizlet'
  | 'gimkit'
  | 'quizizz'
  | 'nearpod'
  | 'mentimeter';

export type BotStatus =
  | 'idle'
  | 'joining'
  | 'joined'
  | 'answering'
  | 'kicked'
  | 'error'
  | 'leaving';

export type AnswerMode = 'silent' | 'random' | 'correct' | 'wrong' | 'custom';
export type NameMode = 'prefix' | 'paste' | 'random' | 'numbered';
export type LagIntensity = 'low' | 'medium' | 'high' | 'max';
export type LagMode = 'rejoin' | 'answer' | 'malformed' | 'mix';

export interface Choice {
  id: number | string;
  text: string;
}

export interface Question {
  index: number;
  total: number;
  text: string;
  type: 'quiz' | 'truefalse' | 'type' | 'image';
  choices: Choice[];
  correct: (number | string)[];
  confidence: number; // 0..1, how sure the extractor is
  image?: string;
}

export interface BotConfig {
  count: number; // hard-clamped to 500
  nameMode: NameMode;
  prefix: string;
  customNames: string[];
  answerMode: AnswerMode;
  customDistribution: { value: string; weight: number }[];
  joinDelayMin: number;
  joinDelayMax: number;
  answerDelayMin: number;
  answerDelayMax: number;
  antiKick: boolean;
}

export interface BotState {
  id: string;
  name: string;
  status: BotStatus;
  joinedAt: number;
  answers: number;
  score: number;
  lastAction: string;
  error?: string;
}

export interface LagConfig {
  intensity: LagIntensity;
  mode: LagMode;
  acknowledged: boolean;
  independent: boolean;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'success' | 'packet';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  scope: string;
  msg: string;
  data?: unknown;
}

export interface GameInfo {
  pin: string;
  title: string;
  questionCount: number;
  joined: boolean;
  questions?: Question[];
  raw?: unknown;
}

export interface Capabilities {
  join: boolean;
  extract: boolean;
  autoAnswer: boolean;
  /** Manual broadcast can reach a live answer route (not just auto-answer). */
  manualAnswer: boolean;
  lag: boolean;
  cosmetic: boolean;
  scoreHack: boolean;
  typedAnswers: boolean;
  imageQuestions: boolean;
}

export interface AppSettings {
  corsProxy: string;
  defaultJoinDelayMin: number;
  defaultJoinDelayMax: number;
  defaultAnswerDelayMin: number;
  defaultAnswerDelayMax: number;
  maxBots: number; // hard ceiling, never above 500
  packetLogging: boolean;
  notifications: boolean;
}

export const HARD_BOT_LIMIT = 500;

// Optional build-time relay. Set VITE_RELAY_URL in the build environment (or a
// GitHub Actions secret) to preconfigure every browser. This is baked into the
// public JS bundle, so it is not a secret; the Worker's origin lock is what
// keeps other sites from using it.
const BUILT_IN_RELAY = (import.meta.env.VITE_RELAY_URL ?? '').trim();

export const DEFAULT_SETTINGS: AppSettings = {
  corsProxy: BUILT_IN_RELAY,
  defaultJoinDelayMin: 60,
  defaultJoinDelayMax: 320,
  defaultAnswerDelayMin: 400,
  defaultAnswerDelayMax: 1600,
  maxBots: 200,
  packetLogging: false,
  notifications: true,
};
