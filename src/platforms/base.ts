// Common adapter contract. Every platform implements this so the engine never
// needs to know platform specifics. Adding a platform == add one adapter file
// and register it in ./index.ts.

import type {
  Capabilities,
  GameInfo,
  LagMode,
  PlatformId,
  Question,
} from '../types';

export type AdapterLog = (
  level: 'info' | 'warn' | 'error' | 'success' | 'packet',
  msg: string,
  data?: unknown,
) => void;

export type BotStatusEvent =
  | 'joining'
  | 'joined'
  | 'answering'
  | 'kicked'
  | 'error';

export interface BotHandlers {
  onStatus?: (status: BotStatusEvent, detail?: string) => void;
  onQuestion?: (q: Question) => void;
  onScore?: (score: number) => void;
  onPacket?: (direction: 'in' | 'out', data: unknown) => void;
}

export interface BotConnection {
  name: string;
  /** Submit an answer. `value` is a choice id/index or a typed string. */
  answer(value: number | string): Promise<boolean>;
  /** Gracefully release the session. Must never throw. */
  leave(): Promise<void>;
  raw?: unknown;
}

export interface Flooder {
  /** Fire one unit of load. Returns packets actually sent. */
  burst(): Promise<number>;
  /** Tear down any sockets or state. Must never throw. */
  dispose(): void;
}

export interface PlayerInfo {
  name: string;
  score?: number;
  status?: string;
}

export interface PlatformAdapter {
  id: PlatformId;
  name: string;
  color: string;
  origin: string;
  caps: Capabilities;
  /** One-line honesty note shown in the UI about protocol coverage. */
  notes: string;

  /** Fetch public game/quiz metadata and, where the protocol exposes it, answers. */
  resolveGame(pin: string, log: AdapterLog): Promise<GameInfo>;

  /**
   * Optional one-shot connectivity check before a bot pool starts. Throw with a
   * human-readable reason (CORS, bad PIN, missing proxy) to abort the whole
   * pool instead of firing one failed request per bot.
   */
  preflight?(pin: string, log: AdapterLog): Promise<void>;

  /** Register one independent session. Must reject on failure. */
  join(pin: string, name: string, handlers: BotHandlers, log: AdapterLog): Promise<BotConnection>;

  /** Build a flooder for the lag machine. */
  createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder>;

  /** Best-effort roster. Returns [] when the protocol does not expose it. */
  getPlayers?(pin: string): Promise<PlayerInfo[]>;

  /** Optional: platform-specific score manipulation, when the protocol allows. */
  setScore?(pin: string, name: string, score: number): Promise<boolean>;

  /** Optional: force the session to the next question (host-only on most platforms). */
  forceNext?(pin: string): Promise<boolean>;

  /** Optional: cosmetic/blook injection, e.g. Blooket. */
  injectCosmetic?(pin: string, name: string, cosmetic: string): Promise<boolean>;

  /** Release every socket the adapter tracks. */
  disconnectAll(): Promise<void>;
}
