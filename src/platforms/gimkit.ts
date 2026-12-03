// Gimkit adapter — live matchmaker + Blueboat Socket.IO, reverse-engineered.
//
// Verified flow (GimJector v6, works as of late 2026):
//   1. GET  https://www.gimkit.com/join
//        -> <meta property="int:jid" content="...">; the JID is stored reversed.
//   2. clientType = StegCloak.hide(jid, "BSKA", "Gimkit Web Client V3.1")
//        A fresh AES salt per bot yields a unique clientType.
//   3. POST https://www.gimkit.com/api/matchmaker/find-info-from-code { code }
//        -> { roomId }
//   4. POST https://www.gimkit.com/api/matchmaker/join { clientType, name, roomId }
//        -> { serverUrl, roomId, intentId, source }
//   5. source === "original": open
//        wss://<serverUrl host>/blueboat/?id=&EIO=3&transport=websocket
//        send Socket.IO connect ("40") then a msgpack
//        ["blueboat_JOIN_ROOM", { roomId, options: { intent: intentId } }]
//        heartbeat "2" every 25 s; reply "3" to server pings.
//   6. Questions/state arrive as msgpack "message-*" frames with STATE_UPDATE.
//      Answers go out as
//        ["blueboat_SEND_MESSAGE", { room, key: "QUESTION_ANSWERED",
//          data: { questionId, answer: answerId } }]
//
// Limits that are real, not stubs:
//   - Gimkit does not send the correct answer flag to players; answer checking is
//     server-side. The extractor therefore cannot produce a key, and "correct"
//     mode falls back to a random answer.
//   - Rooms with source !== "original" use Colyseus; this adapter refuses them
//     with an explicit message instead of pretending to join.
//   - The browser cannot set Origin: the Blueboat host must accept the app's
//     origin. A CORS proxy is required for steps 1, 3 and 4.
//
// Reverse-engineered: any client update can change the JID meta tag, StegCloak
// password/cover, matchmaker payload or msgpack keys.

import StegCloak from 'stegcloak';
import type { Capabilities, GameInfo, LagMode, Question } from '../types';
import type {
  AdapterLog,
  BotConnection,
  BotHandlers,
  Flooder,
  PlatformAdapter,
  PlayerInfo,
} from './base';
import { getJson, getText, randomId, sendJson, withWsProxy } from './http';

const ORIGIN = 'https://www.gimkit.com';

const CAPS: Capabilities = {
  join: true,
  extract: false,
  autoAnswer: true,
  manualAnswer: true,
  lag: true,
  cosmetic: false,
  scoreHack: false,
  typedAnswers: true,
  imageQuestions: false,
};

/* ------------------------------------------------------------------ msgpack */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function utf8Len(s: string): number {
  return encoder.encode(s).length;
}

function pushUint(out: number[], v: number, bytes: number): void {
  for (let i = bytes - 1; i >= 0; i -= 1) out.push((v >>> (i * 8)) & 0xff);
}

function encodeValue(out: number[], value: unknown): void {
  if (value === null || value === undefined) {
    out.push(0xc0);
    return;
  }
  if (typeof value === 'string') {
    const bytes = encoder.encode(value);
    const len = bytes.length;
    if (len < 32) out.push(0xa0 | len);
    else if (len < 256) out.push(0xd9, len);
    else if (len < 65536) out.push(0xda, len >> 8, len & 0xff);
    else {
      out.push(0xdb);
      pushUint(out, len, 4);
    }
    for (const b of bytes) out.push(b);
    return;
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && Number.isFinite(value)) {
      if (value >= 0 && value < 128) out.push(value);
      else if (value >= 0 && value < 256) out.push(0xcc, value);
      else if (value >= 0 && value < 65536) out.push(0xcd, value >> 8, value & 0xff);
      else if (value >= 0 && value < 4294967296) {
        out.push(0xce);
        pushUint(out, value, 4);
      } else if (value < 0 && value >= -32) out.push(value & 0xff);
      else if (value < 0 && value >= -128) out.push(0xd0, value & 0xff);
      else if (value < 0 && value >= -32768) {
        out.push(0xd1);
        pushUint(out, value & 0xffff, 2);
      } else {
        out.push(0xd3);
        pushUint(out, value, 8);
      }
      return;
    }
    out.push(0xcb);
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, value);
    for (const b of new Uint8Array(buf)) out.push(b);
    return;
  }
  if (typeof value === 'boolean') {
    out.push(value ? 0xc3 : 0xc2);
    return;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    if (len < 16) out.push(0x90 | len);
    else if (len < 65536) out.push(0xdc, len >> 8, len & 0xff);
    else {
      out.push(0xdd);
      pushUint(out, len, 4);
    }
    for (const item of value) encodeValue(out, item);
    return;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => typeof v !== 'function',
    );
    const len = entries.length;
    if (len < 16) out.push(0x80 | len);
    else if (len < 65536) out.push(0xde, len >> 8, len & 0xff);
    else {
      out.push(0xdf);
      pushUint(out, len, 4);
    }
    for (const [k, v] of entries) {
      encodeValue(out, k);
      encodeValue(out, v);
    }
  }
}

function msgpack(value: unknown): Uint8Array {
  const out: number[] = [];
  encodeValue(out, value);
  return new Uint8Array(out);
}

interface Reader {
  view: DataView;
  offset: number;
  bytes: Uint8Array;
}

function readValue(r: Reader): unknown {
  const b = r.bytes[r.offset++];
  if (b === undefined) throw new Error('msgpack eof');

  if (b <= 0x7f) return b;
  if (b >= 0xe0) return b - 0x100;
  if ((b & 0xe0) === 0xa0) return readStr(r, b & 0x1f);
  if ((b & 0xf0) === 0x90) return readArr(r, b & 0x0f);
  if ((b & 0xf0) === 0x80) return readMap(r, b & 0x0f);

  switch (b) {
    case 0xc0:
      return null;
    case 0xc2:
      return false;
    case 0xc3:
      return true;
    case 0xca:
      return r.view.getFloat32((r.offset += 4) - 4);
    case 0xcb:
      return r.view.getFloat64((r.offset += 8) - 8);
    case 0xcc:
      return r.bytes[r.offset++];
    case 0xcd: {
      const v = r.view.getUint16(r.offset);
      r.offset += 2;
      return v;
    }
    case 0xce: {
      const v = r.view.getUint32(r.offset);
      r.offset += 4;
      return v;
    }
    case 0xcf: {
      const v = r.view.getBigUint64(r.offset);
      r.offset += 8;
      return Number(v);
    }
    case 0xd0: {
      const v = r.view.getInt8(r.offset);
      r.offset += 1;
      return v;
    }
    case 0xd1: {
      const v = r.view.getInt16(r.offset);
      r.offset += 2;
      return v;
    }
    case 0xd2: {
      const v = r.view.getInt32(r.offset);
      r.offset += 4;
      return v;
    }
    case 0xd3: {
      const v = r.view.getBigInt64(r.offset);
      r.offset += 8;
      return Number(v);
    }
    case 0xd9:
      return readStr(r, r.bytes[r.offset++]);
    case 0xda: {
      const len = r.view.getUint16(r.offset);
      r.offset += 2;
      return readStr(r, len);
    }
    case 0xdb: {
      const len = r.view.getUint32(r.offset);
      r.offset += 4;
      return readStr(r, len);
    }
    case 0xdc: {
      const len = r.view.getUint16(r.offset);
      r.offset += 2;
      return readArr(r, len);
    }
    case 0xdd: {
      const len = r.view.getUint32(r.offset);
      r.offset += 4;
      return readArr(r, len);
    }
    case 0xde: {
      const len = r.view.getUint16(r.offset);
      r.offset += 2;
      return readMap(r, len);
    }
    case 0xdf: {
      const len = r.view.getUint32(r.offset);
      r.offset += 4;
      return readMap(r, len);
    }
    case 0xc4: {
      const len = r.bytes[r.offset++];
      const v = r.bytes.slice(r.offset, r.offset + len);
      r.offset += len;
      return v;
    }
    case 0xc5: {
      const len = r.view.getUint16(r.offset);
      r.offset += 2;
      const v = r.bytes.slice(r.offset, r.offset + len);
      r.offset += len;
      return v;
    }
    case 0xc6: {
      const len = r.view.getUint32(r.offset);
      r.offset += 4;
      const v = r.bytes.slice(r.offset, r.offset + len);
      r.offset += len;
      return v;
    }
    default:
      throw new Error(`msgpack tag 0x${b.toString(16)} unsupported`);
  }
}

function readStr(r: Reader, len: number): string {
  const v = decoder.decode(r.bytes.subarray(r.offset, r.offset + len));
  r.offset += len;
  return v;
}

function readArr(r: Reader, len: number): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < len; i += 1) out.push(readValue(r));
  return out;
}

function readMap(r: Reader, len: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < len; i += 1) {
    const k = readValue(r);
    out[String(k)] = readValue(r);
  }
  return out;
}

function unpack(payload: Uint8Array): unknown {
  return readValue({
    bytes: payload,
    view: new DataView(payload.buffer, payload.byteOffset, payload.byteLength),
    offset: 0,
  });
}

/* --------------------------------------------------------------- questions */

interface GimkitAnswer {
  _id?: string | number;
  id?: string | number;
  text?: string;
  answer?: string;
  correct?: boolean;
}

interface GimkitQuestion {
  _id?: string | number;
  id?: string | number;
  questionId?: string | number;
  question?: string;
  text?: string;
  prompt?: string;
  answers?: GimkitAnswer[];
  options?: GimkitAnswer[];
  choices?: GimkitAnswer[];
}

type LiveQuestion = Question & { rawId: string | number };

function asId(value: unknown, fallback: string | number): string | number {
  return typeof value === 'number' || typeof value === 'string' ? value : fallback;
}

function isQuestion(raw: unknown): raw is GimkitQuestion {
  if (!raw || typeof raw !== 'object') return false;
  const q = raw as GimkitQuestion;
  const answers = q.answers ?? q.options ?? q.choices;
  return (
    Array.isArray(answers) &&
    answers.length > 0 &&
    typeof (q.question ?? q.text ?? q.prompt) === 'string'
  );
}

function mapQuestion(raw: GimkitQuestion, index: number, total: number): LiveQuestion {
  const answers = raw.answers ?? raw.options ?? raw.choices ?? [];
  const choices = answers.map((a, i) => ({
    id: asId(a._id ?? a.id, i),
    text: String(a.text ?? a.answer ?? `Answer ${i + 1}`),
  }));
  const correct = answers
    .map((a, i) => (a.correct ? asId(a._id ?? a.id, i) : null))
    .filter((v): v is string | number => v !== null);
  return {
    index,
    total,
    text: String(raw.question ?? raw.text ?? raw.prompt ?? `Question ${index + 1}`),
    type: 'quiz',
    choices,
    correct,
    confidence: correct.length > 0 ? 0.9 : 0,
    rawId: asId(raw._id ?? raw.id ?? raw.questionId ?? raw.question, index),
  };
}

function mapQuestions(raw: unknown): LiveQuestion[] {
  const arr = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return arr.filter(isQuestion).map((q, i) => mapQuestion(q, i, arr.length));
}

/* ----------------------------------------------------------------- client */

interface MatchInfo {
  roomId?: string;
  room?: { roomId?: string };
  code?: number | string;
  hostName?: string;
  name?: string;
  title?: string;
}

interface MatchJoin {
  serverUrl?: string;
  roomId?: string;
  intentId?: string | number;
  source?: string;
}

let cachedJid = '';
let cachedJidAt = 0;
const JID_TTL = 120_000;

async function getJid(log: AdapterLog): Promise<string> {
  if (cachedJid && Date.now() - cachedJidAt < JID_TTL) return cachedJid;
  const html = await getText(`${ORIGIN}/join`);
  const meta =
    html.match(/<meta[^>]+property=["']int:jid["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']int:jid["']/i);
  if (!meta) throw new Error('int:jid meta tag not found on gimkit.com/join');
  cachedJid = meta[1].split('').reverse().join('');
  cachedJidAt = Date.now();
  log('info', `Gimkit JID refreshed (${cachedJid.length} chars)`);
  return cachedJid;
}

function makeClientType(jid: string): string {
  // A fresh StegCloak salt per call -> a unique clientType per bot.
  return new StegCloak(true, false).hide(jid, 'BSKA', 'Gimkit Web Client V3.1');
}

async function findRoom(pin: string): Promise<string> {
  const info = await sendJson<MatchInfo>(`${ORIGIN}/api/matchmaker/find-info-from-code`, 'POST', {
    code: pin,
  });
  if (String(info.code) === '404') throw new Error(`Gimkit game "${pin}" not found`);
  const roomId = info.roomId ?? info.room?.roomId;
  if (!roomId) throw new Error('Gimkit matchmaker returned no roomId');
  return roomId;
}

async function matchmake(
  pin: string,
  name: string,
  log: AdapterLog,
): Promise<{ roomId: string; join: MatchJoin }> {
  const roomId = await findRoom(pin);
  const jid = await getJid(log);
  const clientType = makeClientType(jid);
  const join = await sendJson<MatchJoin>(`${ORIGIN}/api/matchmaker/join`, 'POST', {
    clientType,
    name,
    roomId,
  });
  if (!join.serverUrl) throw new Error('Gimkit matchmaker returned no serverUrl');
  return { roomId: join.roomId ?? roomId, join };
}

function blueboatUrl(serverUrl: string): string {
  const rest = serverUrl.replace(/^https?:\/\//i, (m) => (m.toLowerCase() === 'http://' ? 'ws://' : 'wss://'));
  return `${rest.replace(/\/+$/, '')}/blueboat/?id=&EIO=3&transport=websocket`;
}

function blueboatPacket(payload: unknown): ArrayBuffer {
  const body = msgpack(payload);
  const out = new Uint8Array(body.length + 1);
  out[0] = 4; // Socket.IO EIO=3 binary message
  out.set(body, 1);
  return out.buffer;
}

function sendMessage(ws: WebSocket, roomId: string, key: string, data: unknown): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    blueboatPacket({
      type: 2,
      data: ['blueboat_SEND_MESSAGE', { room: roomId, key, data }],
      options: { compress: true },
      nsp: '/',
    }),
  );
}

class GimkitBot implements BotConnection {
  name: string;
  private ws: WebSocket | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private roomId = '';
  private current: LiveQuestion | null = null;
  private currentRawId: string | number = '';
  private joinSent = false;

  constructor(
    private readonly pin: string,
    name: string,
    private readonly handlers: BotHandlers,
    private readonly log: AdapterLog,
    private readonly track: (ws: WebSocket | null) => void,
  ) {
    this.name = name;
  }

  async join(): Promise<void> {
    this.handlers.onStatus?.('joining');
    const { roomId, join } = await matchmake(this.pin, this.name, this.log);
    if ((join.source ?? 'original') !== 'original') {
      throw new Error(
        `Gimkit assigned a ${join.source} room; only Blueboat rooms are implemented`,
      );
    }
    this.roomId = roomId;
    await this.open(blueboatUrl(join.serverUrl!), join.intentId);
  }

  private open(url: string, intentId: string | number | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(withWsProxy(url));
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.track(ws);

      const timeout = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error('Gimkit Blueboat join timed out'));
      }, 15_000);

      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.handlers.onStatus?.('joined');
        this.log('info', `joined Blueboat room ${this.roomId}`);
        resolve();
      };

      const sendJoin = () => {
        if (this.joinSent || ws.readyState !== WebSocket.OPEN) return;
        this.joinSent = true;
        ws.send(
          blueboatPacket({
            type: 2,
            data: [
              'blueboat_JOIN_ROOM',
              { roomId: this.roomId, options: { intent: intentId } },
            ],
            options: { compress: true },
            nsp: '/',
          }),
        );
      };

      ws.onopen = () => {
        // Engine.IO v3 server sends "0" first; the namespace connect ("40")
        // and the Blueboat join are sent from onFrame.
        this.heartbeat = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send('2');
        }, 25_000);
      };

      ws.onmessage = (ev) => {
        try {
          this.onFrame(ev.data, settle, sendJoin);
        } catch (err) {
          this.log('warn', `frame parse failed: ${(err as Error).message}`);
        }
      };

      ws.onerror = () => {
        if (!settled) {
          clearTimeout(timeout);
          reject(new Error('Gimkit socket error (Origin or host rejected?)'));
        }
      };

      ws.onclose = (ev) => {
        this.clearTimers();
        this.track(null);
        if (settled) {
          this.handlers.onStatus?.('kicked', `socket closed (${ev.code})`);
        } else {
          clearTimeout(timeout);
          reject(new Error(`Gimkit socket closed before join (${ev.code})`));
        }
      };
    });
  }

  private onFrame(data: unknown, settle: () => void, sendJoin: () => void): void {
    if (typeof data === 'string') {
      if (data === '2') {
        this.ws?.send('3');
        return;
      }
      if (data.startsWith('0')) {
        // Engine.IO open: connect the default namespace next.
        this.ws?.send('40');
        return;
      }
      if (data.startsWith('40')) {
        // Namespace connected — now ask Blueboat to join the room.
        sendJoin();
        return;
      }
      if (data.startsWith('42') && data.includes('blueboat_JOINED_ROOM')) settle();
      return;
    }

    const bytes = new Uint8Array(data as ArrayBuffer);
    if (bytes.length === 0) return;
    if (bytes[0] !== 4) {
      if (bytes[0] === 0x33) return; // pong frame
      return;
    }
    const decoded = unpack(bytes.subarray(1)) as Record<string, unknown>;
    this.handlers.onPacket?.('in', decoded);
    if (decoded?.type !== 2 || !Array.isArray(decoded.data)) return;
    const [event, payload] = decoded.data as [unknown, unknown];
    if (event === 'blueboat_JOINED_ROOM') {
      settle();
      return;
    }
    if (typeof event === 'string' && event.startsWith('message-') && payload) {
      const msg = payload as { key?: string; data?: any };
      if (msg.key === 'STATE_UPDATE' && msg.data) {
        const { type, value } = msg.data as { type?: string; value?: unknown };
        if (type && /QUESTION/.test(type)) this.ingestQuestions(value);
      } else if (msg.key === 'NEW_QUESTION' || msg.key === 'CURRENT_QUESTION') {
        this.ingestQuestions(msg.data);
      }
    }
  }

  private ingestQuestions(value: unknown): void {
    const list = mapQuestions(value);
    if (list.length === 0) return;
    const latest = list[list.length - 1];
    if (latest.rawId === this.currentRawId) return;
    this.currentRawId = latest.rawId;
    this.current = latest;
    this.handlers.onQuestion?.(latest);
  }

  async answer(value: number | string): Promise<boolean> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.current) return false;
    const byId = this.current.choices.find((c) => String(c.id) === String(value));
    const byIndex = Number.isInteger(Number(value))
      ? this.current.choices[Number(value)]
      : undefined;
    const choice = byId ?? byIndex;
    if (!choice) {
      this.log('warn', `answer "${String(value)}" is not a choice on the current question`);
      return false;
    }
    sendMessage(this.ws, this.roomId, 'QUESTION_ANSWERED', {
      questionId: this.current.rawId,
      answer: choice.id,
    });
    this.handlers.onStatus?.('answering');
    return true;
  }

  async leave(): Promise<void> {
    this.clearTimers();
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.track(null);
  }

  private clearTimers(): void {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }
}

class GimkitFlooder implements Flooder {
  private disposed = false;
  private inflight = 0;

  constructor(
    private readonly pin: string,
    private readonly mode: LagMode,
    private readonly log: AdapterLog,
  ) {}

  async burst(): Promise<number> {
    if (this.disposed || this.inflight > 12) return 0;
    this.inflight += 1;
    let sent = 0;
    try {
      const roomId = await findRoom(this.pin);
      const jid = await getJid(this.log);
      await sendJson(`${ORIGIN}/api/matchmaker/join`, 'POST', {
        clientType: makeClientType(jid),
        name: `lag_${randomId(5)}`,
        roomId,
      }).catch(() => undefined);
      sent += 1;

      if (this.mode === 'malformed') {
        await sendJson(`${ORIGIN}/api/matchmaker/find-info-from-code`, 'POST', {
          code: `lag_${randomId(8)}`,
        }).catch(() => undefined);
        sent += 1;
      }
    } catch {
      sent = Math.max(sent, 1);
    } finally {
      this.inflight -= 1;
    }
    return sent;
  }

  dispose(): void {
    this.disposed = true;
    this.log('info', 'gimkit flooder disposed');
  }
}

export class GimkitAdapter implements PlatformAdapter {
  readonly id = 'gimkit' as const;
  readonly name = 'Gimkit';
  readonly color = '#22c55e';
  readonly origin = ORIGIN;
  readonly caps = CAPS;
  readonly notes =
    'Live Blueboat join is implemented: int:jid scrape, StegCloak clientType, matchmaker, msgpack JOIN_ROOM, heartbeat. Gimkit withholds the correct answer from players, so the extractor reports no key and “correct” mode falls back to a random answer. Colyseus rooms are refused explicitly.';

  private sockets = new Set<WebSocket>();

  async preflight(pin: string, log: AdapterLog): Promise<void> {
    try {
      await sendJson<MatchInfo>(`${ORIGIN}/api/matchmaker/find-info-from-code`, 'POST', {
        code: pin,
      });
      log('info', 'preflight passed: Gimkit matchmaker reachable');
    } catch (err) {
      throw new Error(`Gimkit matchmaker unreachable: ${(err as Error).message}`);
    }
  }

  async resolveGame(pin: string, log: AdapterLog): Promise<GameInfo> {
    try {
      // POST-only on the live client; a GET returns 404/405.
      const info = await sendJson<MatchInfo>(
        `${ORIGIN}/api/matchmaker/find-info-from-code`,
        'POST',
        { code: pin },
      );
      const roomId = info.roomId ?? info.room?.roomId ?? pin;
      log('success', `resolved Gimkit room ${roomId}`);
      return {
        pin,
        title: String(info.title ?? info.name ?? info.hostName ?? `Gimkit ${pin}`),
        questionCount: 0,
        joined: false,
        questions: [],
        raw: info,
      };
    } catch (err) {
      log('warn', `resolve failed: ${(err as Error).message}`);
      throw new Error(`Could not resolve Gimkit room ${pin}: ${(err as Error).message}`);
    }
  }

  async join(
    pin: string,
    name: string,
    handlers: BotHandlers,
    log: AdapterLog,
  ): Promise<BotConnection> {
    const bot = new GimkitBot(pin, name, handlers, log, (ws) => {
      if (ws) this.sockets.add(ws);
      else this.sockets.forEach((s) => {
        if (s.readyState === WebSocket.CLOSED || s.readyState === WebSocket.CLOSING) {
          this.sockets.delete(s);
        }
      });
    });
    await bot.join();
    return bot;
  }

  async createFlooder(pin: string, mode: LagMode, log: AdapterLog): Promise<Flooder> {
    return new GimkitFlooder(pin, mode, log);
  }

  async getPlayers(pin: string): Promise<PlayerInfo[]> {
    try {
      const info = await sendJson<any>(`${ORIGIN}/api/matchmaker/find-info-from-code`, 'POST', {
        code: pin,
      });
      const arr: any[] = Array.isArray(info?.players) ? info.players : [];
      return arr.map((p) => ({
        name: String(p?.name ?? p?.username ?? 'unknown'),
        score: typeof p?.score === 'number' ? p.score : undefined,
      }));
    } catch {
      return [];
    }
  }

  async disconnectAll(): Promise<void> {
    for (const ws of this.sockets) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();
  }
}
