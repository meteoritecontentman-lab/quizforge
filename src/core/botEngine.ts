// Bot engine. One instance per platform tab, created once at app level so
// state survives tab switches. The engine owns spawning, answer scheduling,
// pause/resume/stop, anti-kick rejoin, the lag machine and the exportable
// snapshot that panels subscribe to.
//
// Concurrency: joins run through a small worker pool (6) with a configurable
// inter-join delay. Answers are per-bot timers. 500 bots therefore cost 500
// timers + adapters' sockets, never a blocking loop.

import type { BotConnection, BotHandlers, PlatformAdapter, PlayerInfo } from '../platforms/base';
import type {
  AnswerMode,
  BotConfig,
  BotState,
  GameInfo,
  LagConfig,
  Question,
} from '../types';
import { HARD_BOT_LIMIT } from '../types';
import { generateNames } from './nameGen';
import { logger } from './logger';
import { LagMachine, type LagSnapshot } from './lagMachine';
import { clamp, pick, randDelay, sleep, uid } from './util';

const JOIN_CONCURRENCY = 6;

export interface EngineSnapshot {
  running: boolean;
  paused: boolean;
  pin: string;
  connected: boolean;
  game: GameInfo | null;
  questions: Question[];
  bots: BotState[];
  lag: LagSnapshot;
  /** Set when a pool is aborted for a non-retryable reason (CORS, bad PIN). */
  fatalError: string | null;
}

interface BotRecord {
  state: BotState;
  conn?: BotConnection;
  answerTimer?: ReturnType<typeof setTimeout>;
  rejoinTimer?: ReturnType<typeof setTimeout>;
  rejoinAttempts: number;
  lastQuestion?: Question;
}

type Listener = () => void;

export class BotEngine {
  private bots = new Map<string, BotRecord>();
  private running = false;
  private paused = false;
  private pin = '';
  private game: GameInfo | null = null;
  private questions: Question[] = [];
  private config: BotConfig | null = null;
  private abort: AbortController | null = null;
  private listeners = new Set<Listener>();
  private snap: EngineSnapshot;
  private lag: LagMachine;
  private packetLogging = false;
  private fatalError: string | null = null;

  constructor(private readonly adapter: PlatformAdapter) {
    this.lag = new LagMachine(adapter);
    this.lag.onChange = () => this.emit();
    this.snap = this.buildSnapshot();
  }

  // ---------- store ----------
  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getSnapshot = (): EngineSnapshot => this.snap;

  private buildSnapshot(): EngineSnapshot {
    const bots = [...this.bots.values()].map((b) => b.state);
    return {
      running: this.running,
      paused: this.paused,
      pin: this.pin,
      connected: bots.some((b) => b.status === 'joined' || b.status === 'answering'),
      game: this.game,
      questions: this.questions,
      bots,
      lag: this.lag.getSnapshot(),
      fatalError: this.fatalError,
    };
  }

  private emit(): void {
    this.snap = this.buildSnapshot();
    this.listeners.forEach((l) => l());
  }

  setPacketLogging(on: boolean): void {
    this.packetLogging = on;
  }

  // ---------- discovery ----------
  async resolve(pin: string): Promise<GameInfo> {
    const game = await this.adapter.resolveGame(pin, (level, msg, data) =>
      logger.log(level, this.adapter.name, msg, data),
    );
    this.pin = pin;
    this.game = game;
    this.questions = game.questions ?? [];
    this.emit();
    return game;
  }

  getQuestions(): Question[] {
    return this.questions;
  }

  // ---------- lifecycle ----------
  async start(pin: string, config: BotConfig): Promise<void> {
    if (!this.adapter.caps.join) {
      logger.error(
        this.adapter.name,
        'start refused: this platform cannot register participants from a static page',
      );
      return;
    }
    if (this.running) await this.stop();
    this.bots.clear();
    this.pin = pin;
    this.config = { ...config, count: clamp(Math.floor(config.count), 1, HARD_BOT_LIMIT) };
    this.fatalError = null;
    this.running = false;
    this.paused = false;
    this.abort = new AbortController();
    this.emit();

    // One connectivity check before the pool. Without this, a CORS block or a
    // bad PIN turns into one failed request per bot and an anti-kick retry storm.
    if (this.adapter.preflight) {
      try {
        await this.adapter.preflight(pin, this.adapterLog);
      } catch (err) {
        this.failFatally(
          `Cannot start ${this.adapter.name}: ${(err as Error).message}. ` +
            'If this is a CORS error, set a proxy that forwards the required headers in Settings.',
        );
        throw err;
      }
    }

    this.running = true;
    this.emit();

    const names = generateNames(this.config);
    logger.info(
      this.adapter.name,
      `spawning ${names.length} bots · mode=${this.config.answerMode} · antiKick=${this.config.antiKick}`,
    );

    void this.spawnPool(names);
  }

  private failFatally(message: string): void {
    this.fatalError = message;
    this.running = false;
    try {
      this.abort?.abort();
    } catch {
      /* ignore */
    }
    logger.error(this.adapter.name, message);
    this.emit();
  }

  /** A CORS/network failure will not fix itself on retry; abort the pool. */
  private isFatalNetworkError(err: unknown): boolean {
    const msg = String((err as Error)?.message ?? err).toLowerCase();
    const name = String((err as Error)?.name ?? '').toLowerCase();
    return (
      name === 'typeerror' ||
      name === 'aborterror' ||
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('cors') ||
      msg.includes('load failed') ||
      msg.includes('blocked') ||
      msg.includes('err_failed')
    );
  }

  private async spawnPool(names: string[]): Promise<void> {
    const queue = [...names];
    const workers = Array.from({ length: Math.min(JOIN_CONCURRENCY, queue.length) }, () =>
      this.spawnWorker(queue),
    );
    await Promise.all(workers);
    if (this.running) logger.success(this.adapter.name, 'all join attempts finished');
    this.emit();
  }

  private async spawnWorker(queue: string[]): Promise<void> {
    while (this.running && queue.length > 0) {
      await this.waitWhilePaused();
      if (!this.running) return;
      const name = queue.shift();
      if (!name) return;
      await this.spawnBot(name);
      const delay = randDelay(
        this.config?.joinDelayMin ?? 60,
        this.config?.joinDelayMax ?? 320,
      );
      try {
        await sleep(delay, this.abort?.signal);
      } catch {
        return;
      }
    }
  }

  private async spawnBot(name: string): Promise<void> {
    if (this.fatalError) return;
    const id = uid('bot');
    const rec: BotRecord = {
      rejoinAttempts: 0,
      state: {
        id,
        name,
        status: 'joining',
        joinedAt: 0,
        answers: 0,
        score: 0,
        lastAction: 'joining',
      },
    };
    this.bots.set(id, rec);
    this.emit();
    try {
      rec.conn = await this.adapter.join(this.pin, name, this.makeHandlers(rec), this.adapterLog);
      rec.state.status = 'joined';
      rec.state.joinedAt = Date.now();
      rec.state.lastAction = 'joined';
      logger.success(this.adapter.name, `${name} joined`);
    } catch (err) {
      rec.state.status = 'error';
      rec.state.error = (err as Error).message;
      rec.state.lastAction = 'join failed';
      logger.error(this.adapter.name, `${name} join failed: ${rec.state.error}`);
      if (this.isFatalNetworkError(err)) {
        this.failFatally(
          `${this.adapter.name} could not reach the game: ${rec.state.error}. ` +
            'This is usually CORS or a missing proxy; configure one in Settings.',
        );
        return;
      }
      if (this.config?.antiKick) this.scheduleRejoin(rec);
    }
    this.emit();
  }

  private get adapterLog() {
    return (level: 'info' | 'warn' | 'error' | 'success' | 'packet', msg: string, data?: unknown) =>
      logger.log(level, this.adapter.name, msg, data);
  }

  private makeHandlers(rec: BotRecord): BotHandlers {
    return {
      onStatus: (status, detail) => {
        if (status === 'joined') {
          rec.state.status = 'joined';
          rec.state.lastAction = 'joined';
        } else if (status === 'answering') {
          rec.state.status = 'answering';
        } else if (status === 'kicked') {
          rec.state.status = 'kicked';
          rec.state.lastAction = detail ?? 'kicked';
          logger.warn(this.adapter.name, `${rec.state.name} kicked: ${detail ?? ''}`);
          if (this.config?.antiKick && this.running) this.scheduleRejoin(rec);
        } else if (status === 'error') {
          rec.state.status = 'error';
          rec.state.error = detail ?? 'error';
        }
        this.emit();
      },
      onQuestion: (q) => this.handleQuestion(rec, q),
      onScore: (score) => {
        rec.state.score = score;
        this.emit();
      },
      onPacket: (dir, data) => {
        if (this.packetLogging) {
          logger.packet(this.adapter.name, `${dir} · ${rec.state.name}`, data);
        }
      },
    };
  }

  private handleQuestion(rec: BotRecord, q: Question): void {
    rec.lastQuestion = q;
    if (!this.running || this.paused) return;
    const mode = this.config?.answerMode ?? 'silent';
    if (mode === 'silent') return;
    // Manual broadcasts stay available, but the engine never auto-submits on a
    // platform whose adapter does not advertise automatic answering.
    if (!this.adapter.caps.autoAnswer) return;
    const value = this.pickAnswer(q, mode);
    if (value === null) return;

    const delay = randDelay(
      this.config?.answerDelayMin ?? 400,
      this.config?.answerDelayMax ?? 1600,
    );
    if (rec.answerTimer) clearTimeout(rec.answerTimer);
    rec.answerTimer = setTimeout(() => {
      void (async () => {
        if (!this.running || this.paused || !rec.conn) return;
        const ok = await rec.conn.answer(value);
        if (ok) {
          rec.state.answers += 1;
          rec.state.status = 'answering';
          rec.state.lastAction = `answered q${q.index} → ${String(value)}`;
          this.emit();
        }
      })();
    }, delay);
  }

  private pickAnswer(q: Question, mode: AnswerMode): number | string | null {
    const ids = q.choices.map((c) => c.id);
    const correct = q.correct;

    if (mode === 'correct') {
      if (correct.length) return pick(correct);
      if (ids.length) return pick(ids);
      return null;
    }
    if (mode === 'wrong') {
      const wrong = ids.filter((id) => !correct.includes(id));
      if (wrong.length) return pick(wrong);
      if (ids.length) return pick(ids);
      return null;
    }
    if (mode === 'custom') {
      const dist = (this.config?.customDistribution ?? []).filter((d) => d.weight > 0);
      if (dist.length) {
        const total = dist.reduce((sum, d) => sum + d.weight, 0);
        let r = Math.random() * total;
        for (const d of dist) {
          r -= d.weight;
          if (r <= 0) return this.coerce(d.value, q);
        }
        return this.coerce(dist[dist.length - 1].value, q);
      }
    }
    if (ids.length) return pick(ids);
    if (correct.length) return pick(correct);
    return null;
  }

  private coerce(value: string, q: Question): number | string {
    const byId = q.choices.find((c) => String(c.id) === value);
    if (byId) return byId.id;
    const byText = q.choices.find((c) => c.text === value);
    if (byText) return byText.id;
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }

  private scheduleRejoin(rec: BotRecord): void {
    if (rec.rejoinTimer || this.fatalError) return;
    if (rec.rejoinAttempts >= 6) {
      rec.state.status = 'error';
      rec.state.error = 'rejoin limit reached (6 attempts)';
      rec.state.lastAction = 'gave up';
      logger.warn(this.adapter.name, `${rec.state.name} gave up after 6 rejoin attempts`);
      this.emit();
      return;
    }
    const attempt = rec.rejoinAttempts;
    const backoff = Math.min(30_000, 1500 * 2 ** attempt);
    rec.rejoinTimer = setTimeout(() => {
      rec.rejoinTimer = undefined;
      if (!this.running || this.fatalError) return;
      rec.rejoinAttempts += 1;
      void (async () => {
        try {
          if (rec.conn) await rec.conn.leave();
          rec.conn = undefined;
          rec.state.status = 'joining';
          rec.state.lastAction = 'rejoining';
          this.emit();
          rec.conn = await this.adapter.join(
            this.pin,
            rec.state.name,
            this.makeHandlers(rec),
            this.adapterLog,
          );
          rec.state.status = 'joined';
          rec.state.error = undefined;
          rec.state.lastAction = 'rejoined';
          rec.rejoinAttempts = 0;
          logger.success(this.adapter.name, `${rec.state.name} rejoined`);
        } catch (err) {
          rec.state.status = 'error';
          rec.state.error = (err as Error).message;
          if (this.isFatalNetworkError(err)) {
            this.failFatally(
              `${this.adapter.name} lost connectivity: ${rec.state.error}. ` +
                'Check the PIN and the proxy in Settings.',
            );
            return;
          }
          this.scheduleRejoin(rec);
        }
        this.emit();
      })();
    }, backoff);
  }

  private async waitWhilePaused(): Promise<void> {
    while (this.paused && this.running) {
      try {
        await sleep(200, this.abort?.signal);
      } catch {
        return;
      }
    }
  }

  pause(): void {
    if (!this.running) return;
    this.paused = true;
    logger.info(this.adapter.name, 'paused');
    this.emit();
  }

  resume(): void {
    if (!this.running) return;
    this.paused = false;
    logger.info(this.adapter.name, 'resumed');
    this.emit();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.paused = false;
    this.fatalError = null;
    this.abort?.abort();
    for (const rec of this.bots.values()) {
      if (rec.answerTimer) clearTimeout(rec.answerTimer);
      if (rec.rejoinTimer) clearTimeout(rec.rejoinTimer);
      const conn = rec.conn;
      rec.conn = undefined;
      if (conn) {
        void conn.leave().catch(() => undefined);
      }
      if (rec.state.status === 'joining' || rec.state.status === 'joined' || rec.state.status === 'answering') {
        rec.state.status = 'leaving';
        rec.state.lastAction = 'leave sent';
      }
    }
    await this.lag.stop();
    logger.info(this.adapter.name, 'stopped');
    this.emit();
  }

  clear(): void {
    if (this.running) return;
    this.bots.clear();
    this.game = null;
    this.questions = [];
    this.fatalError = null;
    this.emit();
  }

  // ---------- manual actions ----------
  async broadcastAnswer(value: number | string): Promise<number> {
    let sent = 0;
    for (const rec of this.bots.values()) {
      if (rec.conn && (rec.state.status === 'joined' || rec.state.status === 'answering')) {
        const ok = await rec.conn.answer(value);
        if (ok) {
          rec.state.answers += 1;
          rec.state.status = 'answering';
          sent += 1;
        }
      }
    }
    logger.info(this.adapter.name, `broadcast answer "${String(value)}" → ${sent} bots`);
    this.emit();
    return sent;
  }

  async fetchPlayers(): Promise<PlayerInfo[]> {
    if (!this.adapter.getPlayers) return [];
    try {
      return await this.adapter.getPlayers(this.pin);
    } catch {
      return [];
    }
  }

  async forceNext(): Promise<boolean> {
    if (!this.adapter.forceNext) return false;
    return this.adapter.forceNext(this.pin);
  }

  async applyScore(score: number): Promise<number> {
    if (!this.adapter.setScore) return 0;
    let n = 0;
    for (const rec of this.bots.values()) {
      if (rec.state.status !== 'joined' && rec.state.status !== 'answering') continue;
      const ok = await this.adapter.setScore(this.pin, rec.state.name, score);
      if (ok) n += 1;
    }
    return n;
  }

  async applyCosmetic(cosmetic: string): Promise<number> {
    if (!this.adapter.injectCosmetic) return 0;
    let n = 0;
    for (const rec of this.bots.values()) {
      if (rec.state.status !== 'joined' && rec.state.status !== 'answering') continue;
      const ok = await this.adapter.injectCosmetic(this.pin, rec.state.name, cosmetic);
      if (ok) n += 1;
    }
    return n;
  }

  // ---------- lag ----------
  async startLag(config: LagConfig): Promise<void> {
    if (!this.pin) {
      logger.warn(this.adapter.name, 'set a game PIN before starting the lag machine');
      return;
    }
    await this.lag.start(this.pin, config);
    this.emit();
  }

  async stopLag(): Promise<void> {
    await this.lag.stop();
    this.emit();
  }

  // ---------- export ----------
  exportBots(): string {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const header = ['name', 'status', 'answers', 'score', 'lastAction', 'error'];
    const rows = [...this.bots.values()].map((b) =>
      [
        b.state.name,
        b.state.status,
        String(b.state.answers),
        String(b.state.score),
        b.state.lastAction,
        b.state.error ?? '',
      ]
        .map(esc)
        .join(','),
    );
    return [header.join(','), ...rows].join('\n');
  }
}
