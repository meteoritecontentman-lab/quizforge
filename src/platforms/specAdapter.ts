// Config-driven adapter used by the platforms whose public clients expose a
// REST surface but not a stable, documented socket. Each platform file supplies
// URL templates and a parser; this class does the actual work so the engine
// sees one consistent interface.
//
// Honesty: these endpoints are inferred from public client traffic. They can
// 404, require a same-origin cookie, or block CORS. The Settings → CORS proxy
// field is the intended workaround. Capabilities are set per-platform to match
// what is actually achievable.

import type { Capabilities, GameInfo, LagMode, PlatformId, Question } from '../types';
import type {
  AdapterLog,
  BotConnection,
  BotHandlers,
  Flooder,
  PlatformAdapter,
  PlayerInfo,
} from './base';
import { getJson, randomId, sendJson, sendRaw, withWsProxy } from './http';
import { firstArray } from './http';

export interface SpecConfig {
  id: PlatformId;
  name: string;
  color: string;
  origin: string;
  caps: Capabilities;
  notes: string;
  resolveUrls: ((pin: string) => string)[];
  parseGame: (raw: any, pin: string) => GameInfo;
  joinUrl: (pin: string) => string;
  joinMethod?: 'POST' | 'PUT';
  joinBody: (pin: string, name: string) => unknown;
  answerUrl?: (pin: string) => string;
  answerMethod?: 'POST' | 'PUT';
  answerBody?: (pin: string, name: string, value: number | string) => unknown;
  leaveUrl?: (pin: string) => string;
  leaveMethod?: 'POST' | 'PUT' | 'DELETE';
  leaveBody?: (pin: string, name: string) => unknown;
  playersUrl?: (pin: string) => string;
  parsePlayers?: (raw: any) => PlayerInfo[];
  /** Optional plain-JSON websocket for platforms that push frames. */
  wsUrl?: (pin: string, name: string) => string;
  wsJoin?: (pin: string, name: string) => unknown;
  parseMessage?: (data: any, pin: string) => Question | null;
}

export function mapGenericQuestions(raw: any): Question[] {
  const arr = firstArray(raw, [
    'questions',
    'data.questions',
    'game.questions',
    'items',
    'quiz.questions',
    'content.questions',
  ]);
  return arr.map((q: any, i: number) => {
    const opts = q?.options ?? q?.choices ?? q?.answers ?? q?.answersList ?? q?.items ?? [];
    const texts: string[] = Array.isArray(opts)
      ? opts.map((o: any) =>
          typeof o === 'string' ? o : String(o?.text ?? o?.answer ?? o?.option ?? o?.label ?? ''),
        )
      : [];
    const correctRaw = q?.correct ?? q?.correctAnswer ?? q?.answerIndex ?? q?.correctAnswers;
    let correct: number[] = [];
    if (Array.isArray(correctRaw)) {
      correct = correctRaw
        .map((c: any) => (typeof c === 'number' ? c : texts.indexOf(String(c))))
        .filter((n: number) => n >= 0);
    } else if (typeof correctRaw === 'number') {
      correct = [correctRaw];
    } else if (typeof correctRaw === 'string') {
      const idx = texts.indexOf(correctRaw);
      if (idx >= 0) correct = [idx];
    }
    return {
      index: i,
      total: arr.length,
      text: String(q?.question ?? q?.text ?? q?.prompt ?? q?.title ?? `Question ${i + 1}`),
      type: 'quiz' as const,
      choices: texts.map((t, ci) => ({ id: ci, text: t })),
      correct,
      confidence: correct.length > 0 ? 0.85 : 0,
    };
  });
}

export function basicGame(raw: any, pin: string): GameInfo {
  const questions = firstArray(raw, [
    'questions',
    'data.questions',
    'game.questions',
    'items',
    'quiz.questions',
  ]);
  return {
    pin,
    title: String(raw?.title ?? raw?.name ?? raw?.quiz?.title ?? `Game ${pin}`),
    questionCount: questions.length,
    joined: false,
    raw,
  };
}

class RestBot implements BotConnection {
  name: string;
  private ws?: WebSocket;

  constructor(
    private readonly pin: string,
    name: string,
    private readonly cfg: SpecConfig,
    private readonly handlers: BotHandlers,
    private readonly log: AdapterLog,
  ) {
    this.name = name;
  }

  async join(): Promise<void> {
    await sendJson(
      this.cfg.joinUrl(this.pin),
      this.cfg.joinMethod ?? 'POST',
      this.cfg.joinBody(this.pin, this.name),
    );
    this.handlers.onStatus?.('joined');
    this.openSocket();
  }

  private openSocket(): void {
    if (!this.cfg.wsUrl) return;
    try {
      const ws = new WebSocket(withWsProxy(this.cfg.wsUrl(this.pin, this.name)));
      this.ws = ws;
      ws.addEventListener('open', () => {
        if (this.cfg.wsJoin) {
          try {
            ws.send(JSON.stringify(this.cfg.wsJoin(this.pin, this.name)));
          } catch {
            /* ignore */
          }
        }
      });
      ws.addEventListener('message', (ev) => {
        this.handlers.onPacket?.('in', ev.data);
        if (typeof ev.data !== 'string' || !this.cfg.parseMessage) return;
        try {
          const q = this.cfg.parseMessage(JSON.parse(ev.data), this.pin);
          if (q) this.handlers.onQuestion?.(q);
        } catch {
          /* non-JSON frame */
        }
      });
      ws.addEventListener('close', () => this.handlers.onStatus?.('kicked', 'socket closed'));
    } catch (err) {
      this.log('warn', `socket open failed: ${(err as Error).message}`);
    }
  }

  async answer(value: number | string): Promise<boolean> {
    if (!this.cfg.answerUrl || !this.cfg.answerBody) return false;
    try {
      await sendJson(
        this.cfg.answerUrl(this.pin),
        this.cfg.answerMethod ?? 'POST',
        this.cfg.answerBody(this.pin, this.name, value),
      );
      this.handlers.onStatus?.('answering');
      return true;
    } catch (err) {
      this.log('warn', `answer failed: ${(err as Error).message}`);
      return false;
    }
  }

  async leave(): Promise<void> {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    if (this.cfg.leaveUrl && this.cfg.leaveBody) {
      try {
        await sendJson(
          this.cfg.leaveUrl(this.pin),
          this.cfg.leaveMethod ?? 'POST',
          this.cfg.leaveBody(this.pin, this.name),
        );
      } catch {
        /* platform may not support leave */
      }
    }
  }
}

class SpecFlooder implements Flooder {
  private disposed = false;
  private inflight = 0;

  constructor(
    private readonly pin: string,
    private readonly mode: LagMode,
    private readonly cfg: SpecConfig,
    private readonly log: AdapterLog,
  ) {}

  async burst(): Promise<number> {
    if (this.disposed || this.inflight > 100) return 0;
    this.inflight += 1;
    let sent = 0;
    try {
      if (this.mode === 'rejoin' || this.mode === 'mix') {
        try {
          await sendJson(
            this.cfg.joinUrl(this.pin),
            this.cfg.joinMethod ?? 'POST',
            this.cfg.joinBody(this.pin, `lag_${randomId(4)}`),
          );
          sent += 1;
        } catch {
          sent += 1; // request left the client even if rejected
        }
      }
      if ((this.mode === 'answer' || this.mode === 'mix') && this.cfg.answerUrl && this.cfg.answerBody) {
        try {
          await sendJson(
            this.cfg.answerUrl(this.pin),
            this.cfg.answerMethod ?? 'POST',
            this.cfg.answerBody(this.pin, `lag_${randomId(4)}`, Math.floor(Math.random() * 4)),
          );
          sent += 1;
        } catch {
          sent += 1;
        }
      }
      if (this.mode === 'malformed') {
        await sendRaw(
          this.cfg.joinUrl(this.pin),
          this.cfg.joinMethod ?? 'POST',
          `{"id":"${randomId(6)}","name":`,
        );
        sent += 1;
      }
    } finally {
      this.inflight -= 1;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    this.log('info', `${this.cfg.name} flooder disposed`);
  }
}

export class SpecAdapter implements PlatformAdapter {
  readonly id: PlatformId;
  readonly name: string;
  readonly color: string;
  readonly origin: string;
  readonly caps: Capabilities;
  readonly notes: string;

  constructor(private readonly cfg: SpecConfig) {
    this.id = cfg.id;
    this.name = cfg.name;
    this.color = cfg.color;
    this.origin = cfg.origin;
    this.caps = cfg.caps;
    this.notes = cfg.notes;
  }

  async resolveGame(pin: string, log: AdapterLog): Promise<GameInfo> {
    for (const url of this.cfg.resolveUrls.map((f) => f(pin))) {
      try {
        const raw = await getJson<any>(url);
        const game = this.cfg.parseGame(raw, pin);
        log('success', `resolved "${game.title}" (${game.questionCount} questions)`);
        return game;
      } catch (err) {
        log('warn', `resolve failed: ${(err as Error).message}`);
      }
    }
    throw new Error(`No ${this.name} metadata endpoint accepted PIN ${pin}`);
  }

  async join(
    pin: string,
    name: string,
    handlers: BotHandlers,
    log: AdapterLog,
  ): Promise<BotConnection> {
    const bot = new RestBot(pin, name, this.cfg, handlers, log);
    await bot.join();
    return bot;
  }

  async createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder> {
    return new SpecFlooder(pin, mode, this.cfg, log);
  }

  async getPlayers(pin: string): Promise<PlayerInfo[]> {
    if (!this.cfg.playersUrl) return [];
    try {
      const raw = await getJson<any>(this.cfg.playersUrl(pin));
      if (this.cfg.parsePlayers) return this.cfg.parsePlayers(raw);
      const arr: any[] = Array.isArray(raw) ? raw : firstArray(raw, ['players', 'data.players']);
      return arr.map((p: any) => ({
        name: String(p?.name ?? p?.nickname ?? 'unknown'),
        score: typeof p?.score === 'number' ? p.score : undefined,
      }));
    } catch {
      return [];
    }
  }

  async disconnectAll(): Promise<void> {
    // RestBot sockets self-close; no global registry needed.
  }
}
