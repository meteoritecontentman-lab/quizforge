// Quizlet adapter (Quizlet Live).
//
// Verified surfaces:
//   - Set pages: https://quizlet.com/{setId} contain every term/definition pair
//     in the rendered HTML (`SetPageTerm-content` blocks). Public, no auth.
//   - Live games: the participant client is a cookie-authenticated web socket.
//     There is no public REST join/answer route. The widely used `quizlet-live-bot`
//     extension works by reading `live_previous_game_instance.itemId` from the
//     logged-in cookie, scraping the set page, then clicking DOM options. A
//     headless browser cannot be emulated from a static page, so join/answer are
//     advertised as unavailable instead of faking them.
//
// What this adapter actually does:
//   - If the PIN looks like a numeric set id (or a full quizlet.com set URL), it
//     scrapes term pairs and synthesises matching questions with decoys. That is
//     the same data Quizlet Live would test.
//   - If the PIN is a live game code (e.g. R6W-R8Q) it can only probe the
//     multiplayer REST surface and returns an honest empty result. The live
//     game code does not encode the set id.
//
// Reverse-engineered: DOM class names and the private `webapi/3.4` paths can
// change at any time.

import type { AdapterLog, PlatformAdapter, Flooder, BotConnection, BotHandlers } from './base';
import { SpecAdapter } from './specAdapter';
import type { Capabilities, GameInfo, LagMode, Question } from '../types';
import { getJson, getText, randomId, sendJson } from './http';

const ORIGIN = 'https://quizlet.com';

const CAPS: Capabilities = {
  join: false,
  extract: true,
  autoAnswer: false,
  manualAnswer: false,
  lag: true,
  cosmetic: false,
  scoreHack: false,
  typedAnswers: false,
  imageQuestions: false,
};

function setKey(pin: string): string | null {
  const trimmed = pin.trim();
  if (/^\d{4,12}$/.test(trimmed)) return trimmed;
  const url = trimmed.match(/quizlet\.com\/(?:[a-z]{2}\/)?(\d{4,12})(?:[/?#]|$)/i);
  return url ? url[1] : null;
}

function textOf(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Extract [term, definition] pairs from a rendered Quizlet set page. */
export function parseQuizletPairs(html: string): [string, string][] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const pairs: [string, string][] = [];
  const seen = new Set<string>();

  for (const card of Array.from(doc.querySelectorAll('.SetPageTerm-content'))) {
    const spans = Array.from(card.querySelectorAll('span')).filter((s) => textOf(s).length > 0);
    const term = textOf(spans[0] ?? null);
    const def = textOf(spans[1] ?? null);
    if (!term || !def || term === def) continue;
    const key = `${term}\u0000${def}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([term, def]);
  }

  // Newer pages render each side as a separate TermText container; pair them by row.
  if (pairs.length === 0) {
    const terms = Array.from(doc.querySelectorAll('[data-testid="set-page-term"]'));
    for (const row of terms) {
      const sides = Array.from(row.querySelectorAll('.TermText')).map((el) => textOf(el));
      if (sides.length >= 2 && sides[0] && sides[1] && sides[0] !== sides[1]) {
        const key = `${sides[0]}\u0000${sides[1]}`;
        if (!seen.has(key)) {
          seen.add(key);
          pairs.push([sides[0], sides[1]]);
        }
      }
    }
  }
  return pairs;
}

function shuffle<T>(arr: T[]): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Turn pairs into 4-choice matching questions, the format Quizlet Live uses. */
function pairsToQuestions(pairs: [string, string][]): Question[] {
  return pairs.map(([term, def], i) => {
    const decoys = shuffle(pairs.filter(([, d]) => d !== def).map(([, d]) => d)).slice(0, 3);
    const options = shuffle([def, ...decoys]);
    return {
      index: i,
      total: pairs.length,
      text: term,
      type: 'quiz',
      choices: options.map((text, id) => ({ id, text })),
      correct: [options.indexOf(def)],
      confidence: 0.94,
    };
  });
}

class QuizletFlooder implements Flooder {
  private disposed = false;
  private inflight = 0;

  constructor(
    private readonly pin: string,
    private readonly mode: LagMode,
    private readonly log: AdapterLog,
  ) {}

  async burst(): Promise<number> {
    if (this.disposed || this.inflight > 60) return 0;
    this.inflight += 1;
    let sent = 0;
    try {
      // Authenticated live sockets cannot be opened from a static page. These
      // are unauthenticated probes against the same endpoints the web client
      // uses; they consume request capacity rather than live-session capacity.
      const url = `${ORIGIN}/webapi/3.4/multiplayer/game-instances?gameCode=${encodeURIComponent(this.pin)}`;
      if (this.mode === 'malformed') {
        await sendJson(`${ORIGIN}/webapi/3.4/multiplayer/participants`, 'POST', {
          gameCode: `lag_${randomId(6)}`,
          nickname: 'x'.repeat(512),
          clientType: 'web',
        }).catch(() => undefined);
      } else {
        await getJson(url).catch(() => undefined);
      }
      sent = 1;
    } finally {
      this.inflight -= 1;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    this.log('info', 'quizlet flooder disposed');
  }
}

export class QuizletAdapter extends SpecAdapter implements PlatformAdapter {
  private live = new SpecAdapter({
    id: 'quizlet',
    name: 'Quizlet',
    color: '#ec4899',
    origin: ORIGIN,
    caps: CAPS,
    notes: '',
    resolveUrls: [],
    parseGame: (_raw, pin) => ({
      pin,
      title: `Quizlet ${pin}`,
      questionCount: 0,
      joined: false,
    }),
    joinUrl: () => `${ORIGIN}/webapi/3.4/multiplayer/participants`,
    joinBody: (pin, name) => ({ gameCode: pin, nickname: name, clientType: 'web' }),
    playersUrl: (pin) =>
      `${ORIGIN}/webapi/3.4/multiplayer/participants?gameCode=${encodeURIComponent(pin)}`,
    leaveUrl: () => `${ORIGIN}/webapi/3.4/multiplayer/participants`,
    leaveMethod: 'DELETE',
    leaveBody: (pin, name) => ({ gameCode: pin, nickname: name }),
  });

  constructor() {
    super({
      id: 'quizlet',
      name: 'Quizlet',
      color: '#ec4899',
      origin: ORIGIN,
      caps: CAPS,
      notes:
        'Set pages are scraped for real term pairs (numeric set id or quizlet.com URL required). Live game codes do not encode the set id, and Quizlet Live join/answer is a cookie-authenticated private socket, so live botting is not available from a static page.',
      resolveUrls: [],
      parseGame: (_raw, pin) => ({
        pin,
        title: `Quizlet ${pin}`,
        questionCount: 0,
        joined: false,
      }),
      joinUrl: () => `${ORIGIN}/webapi/3.4/multiplayer/participants`,
      joinBody: (pin, name) => ({ gameCode: pin, nickname: name, clientType: 'web' }),
      playersUrl: (pin) =>
        `${ORIGIN}/webapi/3.4/multiplayer/participants?gameCode=${encodeURIComponent(pin)}`,
      leaveUrl: () => `${ORIGIN}/webapi/3.4/multiplayer/participants`,
      leaveMethod: 'DELETE',
      leaveBody: (pin, name) => ({ gameCode: pin, nickname: name }),
    });
  }

  override async resolveGame(pin: string, log: AdapterLog): Promise<GameInfo> {
    const id = setKey(pin);
    if (id) {
      try {
        const html = await getText(`${ORIGIN}/${id}`);
        const pairs = parseQuizletPairs(html);
        if (pairs.length > 0) {
          const questions = pairsToQuestions(pairs);
          log('success', `scraped ${pairs.length} Quizlet term pairs from set ${id}`);
          return {
            pin,
            title: `Quizlet set ${id}`,
            questionCount: questions.length,
            joined: false,
            questions,
          };
        }
        log('warn', `set ${id} rendered no term pairs (login wall or markup change)`);
        throw new Error(`Quizlet set ${id} rendered no term pairs (login wall or markup change)`);
      } catch (err) {
        log('warn', `set scrape failed: ${(err as Error).message}`);
        throw new Error(`Could not scrape Quizlet set ${id}: ${(err as Error).message}`);
      }
    }

    log(
      'warn',
      'Quizlet Live code detected. The game code does not identify the source set; paste the numeric set id or set URL to extract pairs.',
    );
    throw new Error(
      'Quizlet Live codes do not identify the source set. Paste the numeric set id or quizlet.com set URL instead.',
    );
  }

  override async createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder> {
    return new QuizletFlooder(pin, mode, log);
  }

  // Join/answer intentionally delegate to the honest SpecAdapter path, which
  // surfaces the 401/404 from the private endpoint instead of pretending success.
  override async join(
    pin: string,
    name: string,
    handlers: BotHandlers,
    log: AdapterLog,
  ): Promise<BotConnection> {
    log(
      'warn',
      'Quizlet Live join requires a cookie-authenticated socket; this build cannot register a participant.',
    );
    return this.live.join(pin, name, handlers, log);
  }
}
