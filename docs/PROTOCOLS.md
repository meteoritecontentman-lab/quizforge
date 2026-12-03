# Reverse-engineered protocol notes

Last reviewed: **December 2026**. These notes describe what QuizForge actually implements, not what would be convenient to claim. Every path below is a private client surface and can change without notice.

Legend: **verified** = observed in a working public client/reimplementation; **inferred** = guessed from client traffic or naming; **closed** = requires a first-party cookie, signed token or capability the browser cannot obtain.

---

## Kahoot

**Status:** verified live join, verified challenge extraction, honest gap on live keys.

### Session reservation and token

```
GET https://kahoot.it/reserve/session/{PIN}/?{timestamp}
  -> response header: x-kahoot-session-token: <base64>
  -> body: { challenge: "<javascript function body>", ... }
```

The solved token is **not** the header value. The client XORs the decoded header bytes with the return value of the challenge function:

```
token = xor(base64_decode(header), solveChallenge(challenge))   // then base64url
```

`solveChallenge` strips whitespace, replaces `this.angular.isObject(...)` guards with `true`, and evaluates the function with `new Function`. Consequences:

- CORS must expose `x-kahoot-session-token`; a normal proxy often drops it.
- A strict Content-Security-Policy blocks `new Function`, so the challenge cannot be solved.
- Preview/challenge games (`PIN` starting with `0`) use `GET /rest/challenges/pin/{PIN}` and include a real key.

### CometD socket

```
wss://kahoot.it/cometd/{PIN}/{token}
```

Message envelope is a JSON array of CometD messages:

1. `/meta/handshake` with `ext.timesync` → server returns `clientId`.
2. `/meta/connect` with ack/timesync → repeat to keep the long-poll/websocket session alive.
3. `/service/controller` login:

```json
{
  "channel": "/service/controller",
  "clientId": "...",
  "data": {
    "gameid": "123456",
    "host": "kahoot.it",
    "name": "BotName",
    "type": "login",
    "content": "{\"device\":{\"userAgent\":\"...\",\"screen\":{...}}}"
  }
}
```

4. `/service/controller` returns `loginResponse`; send packet `16` (`usingNamerator: false`) twice like the official client.
5. `/service/player` pushes `data.id` values: `1` ready, `2` start, question packets with `data.content` JSON containing `questionIndex`, `gameBlockType`, `quizQuestionAnswers`, `timeAvailable`.
6. Answer:

```json
{
  "channel": "/service/controller",
  "data": {
    "id": 45,
    "type": "message",
    "content": "{\"choice\":2,\"questionIndex\":0,\"meta\":{\"lag\":123},\"type\":\"quiz\"}"
  }
}
```

Typed questions use `text` instead of `choice`. `answerResponse` carries `score`/`points`/`totalScore`.

**Live keys:** the question packet contains the number of choices and timing, not which choice is correct. The UI marks live extraction as keyless; "correct" mode falls back to a random choice.

---

## Blooket

**Status:** verified join/answer/roster shape; score and cosmetic writes are private Firebase paths.

```
GET  https://api.blooket.com/api/games?gameId={PIN}
POST https://api.blooket.com/api/firebase/join
     { id: PIN, name: "Bot" }
PUT  https://api.blooket.com/api/firebase/answer
     { id: PIN, name: "Bot", question: <question id>, answer: <answer id> }
GET  https://api.blooket.com/api/firebase/players?gameId={PIN}
PUT  https://api.blooket.com/api/firebase/setval
     { path: "{PIN}/c/{name}", val: { b: "Chick", g: 1000000 } }
```

Notes:

- Player records are short-keyed Firebase children: `b` = blook/cosmetic, `g` = gold/score, `c` = player collection.
- `players` may come back as an array, `{players:[...]}`, or a keyed Firebase map; the adapter normalises all three.
- There is **no** leave endpoint. `leave()` intentionally does nothing.
- Blooket's live question stream is bound to the Firebase SDK, which this build does not decode. Auto-answer is therefore `off`; the answer panel sends manual broadcasts.
- Question payloads differ by game mode (`answers`, `correctAnswers`, nested `game.questions`); extraction is best-effort.

---

## Quizlet

**Status:** verified set-page scraping; live join is closed.

```
GET https://quizlet.com/{setId}
```

Pairs live in rendered DOM:

- `.SetPageTerm-content` → first two non-empty `span`s are term and definition.
- Newer markup: `[data-testid="set-page-term"] .TermText` pairs.

The public `quizlet-live-bot` extension works by reading the `live_previous_game_instance` cookie (contains `itemId`) and clicking `.StudentTermGroup-termWrapper` options. That requires an authenticated browser page; it cannot be reproduced by a static SPA. There is no documented participant REST join, and the live socket is cookie-authenticated.

QuizForge therefore:

- accepts a numeric set id or a full `quizlet.com/.../{id}` URL,
- synthesises 4-choice matching questions with decoy definitions,
- marks `join` and `autoAnswer` as unavailable,
- returns an honest warning when given a live game code (the code does not encode the set id).

---

## Gimkit

**Status:** verified live join (Blueboat); correct-answer key unavailable.

### REST phase

```
GET  https://www.gimkit.com/join
     -> <meta property="int:jid" content="...">      (JID stored reversed)
POST https://www.gimkit.com/api/matchmaker/find-info-from-code
     { code: "123456" } -> { roomId }
POST https://www.gimkit.com/api/matchmaker/join
     { clientType, name, roomId }
     -> { serverUrl, roomId, intentId, source }
```

`clientType` is StegCloak-encoded:

```
new StegCloak(true, false).hide(jid, "BSKA", "Gimkit Web Client V3.1")
```

A fresh AES salt per call yields a unique, valid-looking client type per bot. This is why the browser bundle includes StegCloak and Node crypto polyfills.

### Blueboat phase (`source === "original"`)

```
wss://<serverUrl host>/blueboat/?id=&EIO=3&transport=websocket
```

Socket.IO EIO=3 framing:

1. The server sends `0` (Engine.IO open). Reply `40` to connect the default namespace.
2. The server replies `40` (namespace connected); only then send the Blueboat join as a binary message: byte `4` followed by msgpack:

```
["blueboat_JOIN_ROOM", {
  roomId,
  options: { intent: intentId }
}]
```

wrapped as:

```
{ type: 2, data: [...], options: { compress: true }, nsp: "/" }
```

3. Heartbeat: send `2` every 25 s; reply `3` to server pings.
4. Incoming `message-*` frames contain `{ key, data }`:
   - `STATE_UPDATE` with `data.type` / `data.value` → question/state updates.
   - `blueboat_JOINED_ROOM` → join confirmed.
5. Answer:

```
["blueboat_SEND_MESSAGE", {
  room: roomId,
  key: "QUESTION_ANSWERED",
  data: { questionId, answer: answerId }
}]
```

**Hard limits:**

- Gimkit checks answers server-side and does not send players a `correct` flag, so extraction is `off`.
- `source !== "original"` means a Colyseus room. The adapter refuses it with an explicit error; it does not pretend to join.
- The browser cannot set `Origin`. If Blueboat enforces `gimkit.com`, a WebSocket relay is required.
- The JID/meta tag, StegCloak password/cover and msgpack keys are all update-sensitive.

---

## Quizizz

**Status:** verified extraction; live socket not decoded.

```
GET https://quizizz.com/_api/main/game/{roomHash}
  -> { data: { questions: [{
        _id,
        structure: {
          query: { text, answer },
          options: [{ text }],
          answer: number | number[]     // actualIndex, 0-based
        }
     }] } }
```

The `roomHash` is the internal game id, not the short join code. In a joined client it lives at `game.data.roomHash`; a PIN-only resolve usually returns nothing. `structure.answer` is either one index or an array of correct indices (multi-select). The cheat client highlights options by comparing `optionData.actualIndex`.

Live play is driven by a socket namespace; the `_api/join` and `_api/answer` templates in this build are best-effort and may 404. Extraction is the reliable part.

---

## Nearpod

**Status:** verified student REST flow; no participant answer key.

```
POST https://hub.nearpod.com/session/valid_pin
  form: pincode, language                 -> { error_code: 0 } when live

POST https://hub.nearpod.com/session/join
  form: pincode, device_uid, device_type=ipad, token, userId,
        language, firstLoad               -> session payload

POST https://hub.nearpod.com/datasync/lead
  multipart: device_uid, session_uid, nickname, student_id
```

The join response supplies the `session_uid` and the session headers used by
answer submissions:

```
POST https://hub.nearpod.com/datasync/quiz
  { answers, device_uid, session_uid, slide, subslide }

POST https://hub.nearpod.com/datasync/poll
  { answers, device_uid, session_uid, slide, subslide: "0" }
```

Live slides/questions arrive on `https://session.nearpod.com/session` (Socket.IO,
`emit("join", { dui, rd, session_uid })`). That socket is not decoded here, so the
active slide index is unknown and auto-answer stays off. `session/leave` does not
exist. Nearpod never pushes the correct answer to students, so extraction is off.

---

## Mentimeter

**Status:** verified audience protocol.

```
POST https://www.menti.com/core/identifier
  -> { identifier }

GET https://www.menti.com/core/objects/vote_ids/{voteId}
  -> { pace: { active }, questions: [{
        id, vote_key, type, question, choices: [{ id, label }]
     }] }

POST https://www.menti.com/core/vote
  headers: X-Identifier: <identifier>
  body: {
    question: <vote_key>,
    question_type: <type>,      // "choices" | "open" | "choices_images" | ...
    vote: "<choice id | free text>"
  }
```

There is no username; the identifier is the audience identity. Results are presenter-revealed, so there is no answer key. Auto-answer submits a configured response rather than a known-correct one. `choices_images` uses numeric choice ids and the public bot offsets them from the first choice id.

---

## Capability matrix (implementation truth)

| Platform | Join | Extract | Auto-answer | Roster | Score | Cosmetic | Lag | Socket |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Kahoot | verified | challenge only | live (keyless) | packets | — | — | REST reserve | CometD |
| Blooket | verified | best-effort | manual | verified shape | Firebase | Firebase | REST | — |
| Quizlet | closed | set pages | — | — | — | — | REST probes | closed |
| Gimkit | verified | — | Blueboat | — | — | — | matchmaker | Blueboat |
| Quizizz | best-effort | verified | manual | best-effort | — | — | REST | undecoded |
| Nearpod | verified | — | — | verified | — | — | REST probes | socket |
| Mentimeter | verified | — | vote submit | — | — | — | identifier/vote | — |

---

## Fragility checklist

When a platform updates, check these first:

- **Kahoot:** `x-kahoot-session-token` header name, challenge prelude rewrites, CometD `clientId`, login content shape, answer packet `id: 45`.
- **Blooket:** Firebase path prefixes (`/c/`), short keys (`b`, `g`), answer payload field names.
- **Quizlet:** DOM class names and the login wall on set pages.
- **Gimkit:** `int:jid` meta tag, StegCloak password/cover, matchmaker field names, Blueboat event keys, msgpack compression flag.
- **Quizizz:** `_api/main/game` response shape, `structure.answer` type, roomHash location.
- **Nearpod:** `hub.nearpod.com` routes (`session/valid_pin`, `session/join`, `datasync/lead`, `datasync/quiz`), the `npversion`/`subtype` client headers, and the iPad `device_type` value.
- **Mentimeter:** `/core/identifier` response, `vote_key`, `X-Identifier` header, question type strings.

Run `python3 tools/probe.py <platform> <id>` to see the current shape before changing an adapter.
