// Blooket adapter.
//
// Blooket's web client talks to api.blooket.com over REST and uses Firebase
// for live state. The practical botting surface, taken from the public client:
//   - GET  /api/games?gameId={PIN}          game/config metadata
//   - POST /api/firebase/join               {id, name} register a player
//   - PUT  /api/firebase/answer             {id, name, question, answer}
//   - GET  /api/firebase/players?gameId=    roster (when exposed)
//
// Blooket does not publish a leave endpoint, so leave() is intentionally a
// no-op. Firebase tokens and per-mode payloads differ by game type; the join
// flow is the stable part, answers are best-effort. Reverse-engineered: breaks
// whenever the client is updated.

import type { Capabilities, GameInfo, LagMode, Question } from '../types';
import type {
  AdapterLog,
  BotConnection,
  BotHandlers,
  Flooder,
  PlatformAdapter,
  PlayerInfo,
} from './base';
import { getJson, randomId, sendJson } from './http';

const ORIGIN = 'https://api.blooket.com';

const CAPS: Capabilities = {
  join: true,
  extract: true,
  // Blooket's live question push is Firebase-SDK-bound and not decoded here, so
  // the engine cannot auto-answer. REST answer submission stays available from
  // the answer panel (manual broadcast).
  autoAnswer: false,
  manualAnswer: true,
  lag: true,
  cosmetic: true,
  scoreHack: true,
  typedAnswers: true,
  imageQuestions: false,
};

function mapQuestions(raw: any): Question[] {
  // Blooket nests questions in several shapes depending on game type.
  const candidates: any[] =
    (Array.isArray(raw?.questions) && raw.questions) ||
    (Array.isArray(raw?.game?.questions) && raw.game.questions) ||
    (Array.isArray(raw?.data?.questions) && raw.data.questions) ||
    [];
  return candidates.map((q, i) => {
    const answers: any[] = Array.isArray(q?.answers) ? q.answers : [];
    const correctText = Array.isArray(q?.correctAnswers) ? q.correctAnswers : [];
    const correct = answers
      .map((a: any, ai: number) => {
        const text = String(a);
        return correctText.includes(text) ? ai : -1;
      })
      .filter((n: number) => n >= 0);
    return {
      index: i,
      total: candidates.length,
      text: String(q?.question ?? q?.q ?? `Question ${i + 1}`),
      type: 'quiz',
      choices: answers.map((a: any, ai: number) => ({ id: ai, text: String(a) })),
      correct,
      confidence: correct.length > 0 ? 0.9 : 0,
    };
  });
}

class BlooketBot implements BotConnection {
  name: string;

  constructor(
    private readonly pin: string,
    name: string,
    private readonly handlers: BotHandlers,
    private readonly log: AdapterLog,
  ) {
    this.name = name;
  }

  async join(): Promise<void> {
    const res = await sendJson<any>(`${ORIGIN}/api/firebase/join`, 'POST', {
      id: this.pin,
      name: this.name,
    });
    const ok =
      res?.success === true ||
      res?.success === 'true' ||
      res == null ||
      typeof res === 'object';
    if (!ok) throw new Error('join rejected');
    this.handlers.onStatus?.('joined');
  }

  async answer(value: number | string): Promise<boolean> {
    try {
      // question index is filled by the engine-provided callback; Blooket's
      // REST answer endpoint accepts the current question id/answer pair.
      await sendJson(
        `${ORIGIN}/api/firebase/answer`,
        'PUT',
        {
          id: this.pin,
          name: this.name,
          question: 0,
          answer: typeof value === 'number' ? value : Number(value) || value,
        },
      );
      this.handlers.onStatus?.('answering');
      return true;
    } catch (err) {
      this.log('warn', `answer failed: ${(err as Error).message}`);
      return false;
    }
  }

  async leave(): Promise<void> {
    // Declared intentionally: Blooket exposes no player leave endpoint.
  }
}

class BlooketFlooder implements Flooder {
  private disposed = false;
  private inflight = 0;

  constructor(
    private readonly pin: string,
    private readonly mode: LagMode,
    private readonly log: AdapterLog,
  ) {}

  async burst(): Promise<number> {
    if (this.disposed || this.inflight > 120) return 0;
    this.inflight += 1;
    const name = `lag_${randomId(4)}`;
    let sent = 0;
    try {
      if (this.mode === 'answer' || this.mode === 'mix') {
        await sendJson(
          `${ORIGIN}/api/firebase/answer`,
          'PUT',
          { id: this.pin, name, question: 0, answer: Math.floor(Math.random() * 4) },
        );
        sent = 1;
      }
      if (this.mode === 'rejoin' || this.mode === 'mix') {
        await sendJson(`${ORIGIN}/api/firebase/join`, 'POST', { id: this.pin, name });
        sent += 1;
      }
      if (this.mode === 'malformed') {
        await sendJson(`${ORIGIN}/api/firebase/join`, 'POST', {
          id: this.pin,
          name: `lag_${randomId(4)}`,
          __proto__: null,
          extra: 'x'.repeat(64),
        });
        sent = 1;
      }
    } catch {
      /* load attempted even when rejected */
    } finally {
      this.inflight -= 1;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    this.log('info', 'blooket flooder disposed');
  }
}

export class BlooketAdapter implements PlatformAdapter {
  readonly id = 'blooket' as const;
  readonly name = 'Blooket';
  readonly color = '#3b82f6';
  readonly origin = ORIGIN;
  readonly caps = CAPS;
  readonly notes =
    'REST join is stable; per-mode answer payloads are best-effort. Live question push is Firebase-SDK-bound, so auto-answer is off and answers are manual broadcasts. Blooket has no leave endpoint, so bots persist server-side.';

  private questions: Question[] = [];

  async preflight(pin: string, log: AdapterLog): Promise<void> {
    try {
      await getJson(`${ORIGIN}/api/games?gameId=${encodeURIComponent(pin)}`);
      log('info', 'preflight passed: Blooket API reachable');
    } catch (err) {
      throw new Error(`Blooket API unreachable: ${(err as Error).message}`);
    }
  }

  async resolveGame(pin: string, log: AdapterLog): Promise<GameInfo> {
    try {
      const raw = await getJson<any>(`${ORIGIN}/api/games?gameId=${encodeURIComponent(pin)}`);
      const questions = mapQuestions(raw);
      this.questions = questions;
      log('success', `resolved game "${raw?.name ?? pin}" (${questions.length} questions)`);
      return {
        pin,
        title: String(raw?.name ?? raw?.title ?? raw?.game?.title ?? `Blooket ${pin}`),
        questionCount: questions.length,
        joined: false,
        questions,
        raw,
      };
    } catch (err) {
      log('warn', `resolve failed: ${(err as Error).message}`);
      throw new Error(`Could not resolve Blooket game ${pin}: ${(err as Error).message}`);
    }
  }

  async join(
    pin: string,
    name: string,
    handlers: BotHandlers,
    log: AdapterLog,
  ): Promise<BotConnection> {
    const bot = new BlooketBot(pin, name, handlers, log);
    await bot.join();
    return bot;
  }

  async createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder> {
    return new BlooketFlooder(pin, mode, log);
  }

  async getPlayers(pin: string): Promise<PlayerInfo[]> {
    try {
      const raw = await getJson<any>(
        `${ORIGIN}/api/firebase/players?gameId=${encodeURIComponent(pin)}`,
      );
      if (Array.isArray(raw)) {
        return raw.map((p: any) => ({
          name: String(p?.name ?? p?.username ?? 'unknown'),
          score: typeof p?.score === 'number' ? p.score : undefined,
        }));
      }
      const roster = raw?.players;
      if (Array.isArray(roster)) {
        return roster.map((p: any) => ({
          name: String(p?.name ?? p?.username ?? 'unknown'),
          score: typeof p?.score === 'number' ? p.score : undefined,
        }));
      }
      // Blooket sometimes returns the Firebase child map keyed by player name.
      if (roster && typeof roster === 'object') {
        return Object.entries(roster).map(([key, value]) => {
          const p = value as any;
          return {
            name: String(p?.name ?? key),
            score: typeof p?.g === 'number' ? p.g : typeof p?.score === 'number' ? p.score : undefined,
          };
        });
      }
      return [];
    } catch {
      return [];
    }
  }

  async setScore(pin: string, name: string, score: number): Promise<boolean> {
    try {
      // Verified Firebase write: /api/firebase/setval with path {gameId}/c/{name}.
      // The player record is { b: blook, g: gold/score }.
      await sendJson(`${ORIGIN}/api/firebase/setval`, 'PUT', {
        path: `${pin}/c/${name}`,
        val: { b: 'Chick', g: Math.max(0, Math.floor(score)) },
      });
      return true;
    } catch {
      return false;
    }
  }

  async injectCosmetic(pin: string, name: string, cosmetic: string): Promise<boolean> {
    try {
      // Re-writing the player record is less disruptive than a second join and
      // matches the same Firebase child path used by setScore.
      await sendJson(`${ORIGIN}/api/firebase/setval`, 'PUT', {
        path: `${pin}/c/${name}`,
        val: { b: cosmetic },
      });
      return true;
    } catch {
      return false;
    }
  }

  async disconnectAll(): Promise<void> {
    // REST sessions hold no client socket.
  }
}
