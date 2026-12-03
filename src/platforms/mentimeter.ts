// Mentimeter adapter — verified against the public web client (menti-bot).
//
// Audience flow:
//   1. POST https://www.menti.com/core/identifier
//        -> { identifier }                      (one per audience session)
//   2. GET  https://www.menti.com/core/objects/vote_ids/{voteId}
//        -> { pace: { active }, questions: [{ id, vote_key, type, question, choices }] }
//   3. POST https://www.menti.com/core/vote
//        headers: X-Identifier: <identifier>
//        body:    { question: vote_key, question_type: type, vote: "<choice id|text>" }
//
// There is no participant-facing answer key: results are presenter-revealed, so
// `correct` is always empty and auto-answer is limited to submitting a configured
// response (random/custom/manual). The identifier replaces a username; Mentimeter
// does not ask audience members for a name.
//
// Reverse-engineered: CORS blocks direct browser calls, so the Settings proxy is
// required. The vote id is the six/eight digit code from menti.com.

import type { Capabilities, GameInfo, LagMode, Question } from '../types';
import type {
  AdapterLog,
  BotConnection,
  BotHandlers,
  Flooder,
  PlatformAdapter,
} from './base';
import { getJson, randomId, sendJson } from './http';

const ORIGIN = 'https://www.menti.com';

const CAPS: Capabilities = {
  join: true,
  extract: true,
  autoAnswer: true,
  manualAnswer: true,
  lag: true,
  cosmetic: false,
  scoreHack: false,
  typedAnswers: true,
  imageQuestions: true,
};

interface RawChoice {
  id: string | number;
  label?: string;
  text?: string;
}

interface RawQuestion {
  id: string;
  vote_key: string;
  type: string;
  question?: string;
  choices?: RawChoice[];
}

interface VoteData {
  pace?: { active?: string };
  questions?: RawQuestion[];
  title?: string;
  name?: string;
}

interface ActiveQuestion {
  raw: RawQuestion;
  question: Question;
}

function questionType(t: string): Question['type'] {
  if (t === 'open') return 'type';
  if (t === 'choices_images') return 'image';
  return 'quiz';
}

function mapOne(raw: RawQuestion, index: number, total: number): Question {
  const choices = Array.isArray(raw.choices)
    ? raw.choices.map((c) => ({
        id: String(c.id),
        text: String(c.label ?? c.text ?? c.id),
      }))
    : [];
  return {
    index,
    total,
    text: String(raw.question ?? `Mentimeter question ${index + 1}`),
    type: questionType(String(raw.type)),
    choices,
    correct: [],
    confidence: 0,
  };
}

function mapQuestions(data: VoteData): Question[] {
  const arr = Array.isArray(data.questions) ? data.questions : [];
  return arr.map((q, i) => mapOne(q, i, arr.length));
}

function activeFrom(data: VoteData): ActiveQuestion | null {
  const arr = Array.isArray(data.questions) ? data.questions : [];
  const active = data.pace?.active;
  if (!active) return null;
  const index = arr.findIndex((q) => String(q.id) === String(active));
  if (index < 0) return null;
  return { raw: arr[index], question: mapOne(arr[index], index, arr.length) };
}

class MentiBot implements BotConnection {
  name: string;
  private identifier = '';
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly pin: string,
    name: string,
    private readonly adapter: MentimeterAdapter,
    private readonly handlers: BotHandlers,
    private readonly log: AdapterLog,
  ) {
    this.name = name;
  }

  async join(): Promise<void> {
    const res = await sendJson<{ identifier?: string }>(
      `${ORIGIN}/core/identifier`,
      'POST',
      {},
      { accept: 'application/json' },
    );
    if (!res.identifier) throw new Error('Mentimeter did not issue an identifier');
    this.identifier = res.identifier;
    this.handlers.onStatus?.('joined');
    this.log('info', `identifier ${this.identifier.slice(0, 8)}… issued`);

    // The adapter polls the vote id once for everyone and broadcasts changes.
    this.unsubscribe = this.adapter.subscribeQuestions((q) => this.handlers.onQuestion?.(q));
  }

  async answer(value: number | string): Promise<boolean> {
    try {
      const active = await this.adapter.getActiveQuestion();
      if (!active) {
        this.log('warn', 'no active Mentimeter question');
        return false;
      }
      await sendJson(
        `${ORIGIN}/core/vote`,
        'POST',
        {
          question: active.raw.vote_key,
          question_type: active.raw.type,
          vote: String(value),
        },
        { 'X-Identifier': this.identifier, accept: 'application/json' },
      );
      this.handlers.onStatus?.('answering');
      return true;
    } catch (err) {
      this.log('warn', `vote failed: ${(err as Error).message}`);
      return false;
    }
  }

  async leave(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    // Mentimeter has no participant leave endpoint; the identifier simply expires.
  }
}

class MentiFlooder implements Flooder {
  private disposed = false;
  private inflight = 0;

  constructor(
    private readonly pin: string,
    private readonly mode: LagMode,
    private readonly adapter: MentimeterAdapter,
    private readonly log: AdapterLog,
  ) {}

  async burst(): Promise<number> {
    if (this.disposed || this.inflight > 80) return 0;
    this.inflight += 1;
    let sent = 0;
    try {
      if (this.mode === 'malformed') {
        await sendJson(
          `${ORIGIN}/core/vote`,
          'POST',
          { question: `lag_${randomId(5)}`, question_type: 'choices', vote: 999999 },
          { 'X-Identifier': `lag_${randomId(8)}` },
        );
        sent += 1;
        return sent;
      }

      const res = await sendJson<{ identifier?: string }>(
        `${ORIGIN}/core/identifier`,
        'POST',
        {},
        { accept: 'application/json' },
      );
      sent += 1;
      if (!res.identifier) return sent;

      if (this.mode === 'answer' || this.mode === 'mix') {
        const active = await this.adapter.getActiveQuestion();
        if (active) {
          const choice =
            active.question.choices.length > 0
              ? active.question.choices[Math.floor(Math.random() * active.question.choices.length)].id
              : String(Math.floor(Math.random() * 100));
          await sendJson(
            `${ORIGIN}/core/vote`,
            'POST',
            {
              question: active.raw.vote_key,
              question_type: active.raw.type,
              vote: String(choice),
            },
            { 'X-Identifier': res.identifier },
          );
          sent += 1;
        }
      }
    } catch {
      // The request still left the client; count it as load attempted.
      sent = Math.max(1, sent);
    } finally {
      this.inflight -= 1;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    this.log('info', 'mentimeter flooder disposed');
  }
}

export class MentimeterAdapter implements PlatformAdapter {
  readonly id = 'mentimeter' as const;
  readonly name = 'Mentimeter';
  readonly color = '#eab308';
  readonly origin = ORIGIN;
  readonly caps = CAPS;
  readonly notes =
    'Verified audience flow: /core/identifier, /core/objects/vote_ids/{id} and /core/vote. Results are presenter-revealed, so there is no answer key and auto-answer submits a chosen response rather than a known-correct one.';

  private data: VoteData | null = null;
  private dataAt = 0;
  private pending: Promise<VoteData> | null = null;
  private active: ActiveQuestion | null = null;
  private lastActiveId = '';
  private subscribers = new Set<(q: Question) => void>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  private async fetchVotes(force = false): Promise<VoteData> {
    if (!force && this.data && Date.now() - this.dataAt < 2200) return this.data;
    if (this.pending) return this.pending;
    const pin = this.pin;
    if (!pin) throw new Error('no vote id');
    this.pending = getJson<VoteData>(
      `${ORIGIN}/core/objects/vote_ids/${encodeURIComponent(pin)}`,
      { accept: 'application/json' },
    )
      .then((data) => {
        this.data = data;
        this.dataAt = Date.now();
        const next = activeFrom(data);
        if (next) {
          this.active = next;
          if (String(next.raw.id) !== this.lastActiveId) {
            this.lastActiveId = String(next.raw.id);
            this.subscribers.forEach((cb) => cb(next.question));
          }
        }
        return data;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  private pin = '';

  async preflight(pin: string, log: AdapterLog): Promise<void> {
    this.pin = pin;
    await this.fetchVotes(true);
    log('info', 'preflight passed: Mentimeter vote id reachable');
  }

  async resolveGame(pin: string, log: AdapterLog): Promise<GameInfo> {
    this.pin = pin;
    this.active = null;
    this.lastActiveId = '';
    try {
      const data = await this.fetchVotes(true);
      const questions = mapQuestions(data);
      log('success', `resolved ${questions.length} Mentimeter questions`);
      return {
        pin,
        title: String(data.title ?? data.name ?? `Mentimeter ${pin}`),
        questionCount: questions.length,
        joined: false,
        questions,
        raw: data,
      };
    } catch (err) {
      log('warn', `resolve failed: ${(err as Error).message}`);
      throw new Error(`Could not resolve Mentimeter ${pin}: ${(err as Error).message}`);
    }
  }

  async getActiveQuestion(): Promise<ActiveQuestion | null> {
    if (this.active) {
      // A vote id can advance; refresh in the background at a low rate.
      if (Date.now() - this.dataAt > 2200) void this.fetchVotes(true).catch(() => undefined);
      return this.active;
    }
    try {
      const data = await this.fetchVotes(true);
      return activeFrom(data);
    } catch {
      return null;
    }
  }

  subscribeQuestions(cb: (q: Question) => void): () => void {
    this.subscribers.add(cb);
    if (this.active) cb(this.active.question);
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (this.subscribers.size === 0) return;
        void this.fetchVotes(true).catch(() => undefined);
      }, 2500);
    }
    return () => {
      this.subscribers.delete(cb);
      if (this.subscribers.size === 0 && this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    };
  }

  async join(
    pin: string,
    name: string,
    handlers: BotHandlers,
    log: AdapterLog,
  ): Promise<BotConnection> {
    this.pin = pin;
    const bot = new MentiBot(pin, name, this, handlers, log);
    await bot.join();
    return bot;
  }

  async createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder> {
    this.pin = pin;
    return new MentiFlooder(pin, mode, this, log);
  }

  async disconnectAll(): Promise<void> {
    this.subscribers.clear();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
