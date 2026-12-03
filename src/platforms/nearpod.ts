// Nearpod adapter — verified against the student web client.
//
// Student flow (captured from nearpod.com/student):
//   1. POST https://hub.nearpod.com/session/valid_pin
//        form: pincode, language            -> { error_code: 0 } when live
//   2. POST https://hub.nearpod.com/session/join
//        form: pincode, device_uid, device_type=ipad, token, userId,
//              language, firstLoad            -> session payload
//   3. POST https://hub.nearpod.com/datasync/lead
//        multipart: device_uid, session_uid, nickname, student_id
//   4. Live session socket: https://session.nearpod.com/session (Socket.IO,
//        emit "join" { dui, rd, session_uid }); slides/questions arrive there.
//
// Answers are submitted with the session headers returned by join:
//   POST https://hub.nearpod.com/datasync/quiz
//        { answers, device_uid, session_uid, slide, subslide }
//   POST https://hub.nearpod.com/datasync/poll
//        { answers, device_uid, session_uid, slide, subslide: "0" }
// The active slide index is only known from the live socket, so this build
// does not auto-answer and does not guess a slide. Manual broadcast is a no-op.
//
// Nearpod never pushes a correct-answer key to students: extraction stays off.
// Reverse-engineered: breaks on API version bumps.

import type { Capabilities, GameInfo, LagMode } from '../types';
import type {
  AdapterLog,
  BotConnection,
  BotHandlers,
  Flooder,
  PlatformAdapter,
  PlayerInfo,
} from './base';
import { getJson, randomId, sendForm, sendFormData, sendRaw } from './http';

const HUB = 'https://hub.nearpod.com/';
const CLIENT_HEADERS: Record<string, string> = {
  npversion: '8.4.1',
  subtype: 'html',
  'real-subtype': 'web-client',
};

const CAPS: Capabilities = {
  join: true,
  extract: false,
  autoAnswer: false,
  manualAnswer: false,
  lag: true,
  cosmetic: false,
  scoreHack: false,
  typedAnswers: true,
  imageQuestions: true,
};

interface HubError {
  error_code?: number;
  message?: string;
}

interface JoinResponse extends HubError {
  session_uid?: string;
  uid?: string;
  student_id?: string;
  participant_id?: string;
  userRd?: string;
  headers?: Record<string, string>;
  session?: {
    session_uid?: string;
    uid?: string;
    title?: string;
    userRd?: string;
    headers?: Record<string, string>;
  };
}

function deviceUid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through to a random id */
  }
  return `${randomId(8)}-${randomId(4)}-${randomId(4)}-${randomId(12)}`;
}

function cleanPin(pin: string): string {
  const clean = pin.trim().toUpperCase();
  if (!clean) throw new Error('enter a Nearpod lesson code');
  return clean;
}

function check(res: HubError): void {
  if (typeof res.error_code === 'number' && res.error_code !== 0) {
    throw new Error(res.message || `Nearpod error ${res.error_code}`);
  }
}

/** POST the exact student join form and normalise the session identifiers. */
async function joinSession(
  pin: string,
  uid: string,
): Promise<{ sessionUid: string; studentId: string; userRd: string; headers: Record<string, string> }> {
  const res = await sendForm<JoinResponse>(
    `${HUB}session/join`,
    'POST',
    {
      pincode: pin,
      device_uid: uid,
      device_type: 'ipad',
      token: '',
      userId: '',
      language: 'en',
      firstLoad: 'true',
    },
    CLIENT_HEADERS,
  );
  check(res);
  const session = res.session ?? {};
  return {
    sessionUid: String(res.session_uid ?? session.session_uid ?? res.uid ?? session.uid ?? ''),
    studentId: String(res.student_id ?? res.participant_id ?? ''),
    userRd: String(res.userRd ?? session.userRd ?? ''),
    headers: res.headers ?? session.headers ?? {},
  };
}

class NearpodBot implements BotConnection {
  name: string;
  private uid = deviceUid();
  private sessionUid = '';
  private studentId = '';

  constructor(
    private readonly pin: string,
    name: string,
    private readonly handlers: BotHandlers,
    private readonly log: AdapterLog,
  ) {
    this.name = name;
  }

  async join(): Promise<void> {
    const joined = await joinSession(this.pin, this.uid);
    if (!joined.sessionUid) {
      throw new Error('Nearpod join returned no session_uid');
    }
    this.sessionUid = joined.sessionUid;
    this.studentId = joined.studentId;

    // The nickname is registered after the session join, as the web client does.
    try {
      await sendFormData(
        `${HUB}datasync/lead`,
        {
          device_uid: this.uid,
          session_uid: this.sessionUid,
          nickname: this.name,
          student_id: this.studentId,
        },
        joined.headers,
      );
      this.log('info', `registered nickname "${this.name}"`);
    } catch (err) {
      this.log('warn', `nickname registration failed: ${(err as Error).message}`);
    }

    this.handlers.onStatus?.('joined');
  }

  async answer(): Promise<boolean> {
    // datasync/quiz needs the live slide index that only the session socket
    // delivers. This build does not decode that socket, so it refuses rather
    // than guessing a slide and sending a stray submission.
    this.log('warn', 'Nearpod answers require the live session socket (not implemented)');
    return false;
  }

  async leave(): Promise<void> {
    // No participant leave route exists (session/leave returns "does not exist").
    this.log('info', 'Nearpod has no participant leave endpoint; session expires');
  }
}

class NearpodFlooder implements Flooder {
  private disposed = false;
  private inflight = 0;

  constructor(
    private readonly pin: string,
    private readonly mode: LagMode,
    private readonly log: AdapterLog,
  ) {}

  async burst(): Promise<number> {
    if (this.disposed || this.inflight > 80) return 0;
    this.inflight += 1;
    let sent = 0;
    try {
      if (this.mode === 'malformed') {
        await sendRaw(
          `${HUB}session/join`,
          'POST',
          'pincode=lag&device_uid=',
          { 'content-type': 'application/x-www-form-urlencoded', ...CLIENT_HEADERS },
        );
        return 1;
      }

      // valid_pin is cheap and always present on the student path.
      await sendForm(`${HUB}session/valid_pin`, 'POST', { pincode: this.pin, language: 'en' }, CLIENT_HEADERS);
      sent += 1;

      if (this.mode === 'rejoin' || this.mode === 'mix') {
        await sendForm(
          `${HUB}session/join`,
          'POST',
          {
            pincode: this.pin,
            device_uid: deviceUid(),
            device_type: 'ipad',
            token: '',
            userId: '',
            language: 'en',
            firstLoad: 'true',
          },
          CLIENT_HEADERS,
        ).catch(() => undefined);
        sent += 1;
      }
    } catch {
      // The request still left the browser; count it as attempted load.
      sent = Math.max(1, sent);
    } finally {
      this.inflight -= 1;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    this.log('info', 'nearpod flooder disposed');
  }
}

export class NearpodAdapter implements PlatformAdapter {
  readonly id = 'nearpod' as const;
  readonly name = 'Nearpod';
  readonly color = '#38bdf8';
  readonly origin = 'https://nearpod.com';
  readonly caps = CAPS;
  readonly notes =
    'Verified student flow: POST hub.nearpod.com/session/valid_pin, session/join, then datasync/lead for the nickname. There is no student answer key; answers need the live session socket, so auto-answer is off.';

  async preflight(pin: string, log: AdapterLog): Promise<void> {
    const clean = cleanPin(pin);
    const res = await sendForm<HubError>(
      `${HUB}session/valid_pin`,
      'POST',
      { pincode: clean, language: 'en' },
      CLIENT_HEADERS,
    );
    check(res);
    log('info', 'preflight passed: Nearpod code is live');
  }

  async resolveGame(pin: string, log: AdapterLog): Promise<GameInfo> {
    const clean = cleanPin(pin);
    try {
      const valid = await sendForm<HubError>(
        `${HUB}session/valid_pin`,
        'POST',
        { pincode: clean, language: 'en' },
        CLIENT_HEADERS,
      );
      check(valid);

      // session/{pin} is the client's session descriptor; title is best-effort.
      let title = `Nearpod ${clean}`;
      try {
        const info = await getJson<any>(
          `${HUB}session/${encodeURIComponent(clean)}`,
          CLIENT_HEADERS,
        );
        const s = info?.session ?? info;
        if (s && typeof s.title === 'string' && s.title) title = s.title;
      } catch {
        /* title is optional */
      }

      log('success', `Nearpod session ${clean} is live (answer key not exposed)`);
      return { pin: clean, title, questionCount: 0, joined: false };
    } catch (err) {
      log('warn', `resolve failed: ${(err as Error).message}`);
      throw new Error(`Could not validate Nearpod code ${clean}: ${(err as Error).message}`);
    }
  }

  async join(
    pin: string,
    name: string,
    handlers: BotHandlers,
    log: AdapterLog,
  ): Promise<BotConnection> {
    const bot = new NearpodBot(cleanPin(pin), name, handlers, log);
    await bot.join();
    return bot;
  }

  async createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder> {
    return new NearpodFlooder(cleanPin(pin), mode, log);
  }

  async getPlayers(): Promise<PlayerInfo[]> {
    // The roster is teacher-scoped (api.nearpod.com/v1/hub/session/...); no
    // verified participant-facing roster route exists.
    return [];
  }

  async disconnectAll(): Promise<void> {
    // Stateless REST sessions; nothing to tear down.
  }
}
