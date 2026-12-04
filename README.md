# QuizForge

**Live:** <https://meteoritecontentman-lab.github.io/quizforge/>

A pure-static, client-side quiz-platform automation suite for **Kahoot, Blooket, Quizlet, Gimkit, Quizizz, Nearpod and Mentimeter**. Built with Vite + React + TypeScript and deployable to GitHub Pages with no backend, database or build-time secrets.

> **Live platforms need a one-time relay.** Browsers block the quiz APIs cross-origin, so the static page cannot read them directly. Deploy the included Cloudflare Worker once ([`relay/README.md`](relay/README.md)) and paste its URL into **Settings → CORS proxy**. Until then the app shows a **One-time setup** banner and refuses to spawn a failed pool.

> **Use only on games you host or are explicitly authorised to test.** Automated traffic can violate platform terms of service, disrupt other players and get accounts or networks rate-limited. The lag machine sends real requests from your browser and has no stealth mode.

---

## What it does

| Area | Capability |
| --- | --- |
| Answer extractor | Resolve a PIN/game id, list questions and keys where the platform exposes them, broadcast an answer to every bot. |
| Botter | Up to **500** independent sessions, configurable concurrency, join-rate limiting, pause/resume/stop, anti-kick auto-rejoin. |
| Answer modes | Silent, random, correct, wrong, custom weighted distribution. Human-like per-bot delays. |
| Name modes | Realistic random, prefix + suffix, numbered, bulk paste. |
| Session tools | Live bot table, status breakdown, CSV bot export, text log export, packet logger. |
| Utilities | Homoglyph nickname spoof, score write (where supported), instant win, force next, answer spam, cosmetic/blook injection, roster fetch. |
| Lag machine | Low/medium/high/max units per second, four flood modes, safety acknowledgement, live units/sec and heuristic impact meter. |
| UX | Platform tabs, persistent per-tab configuration, bottom status bar (connection, bots, PIN, lag, proxy), settings and help modals, keyboard shortcuts. |

### Keyboard shortcuts

- <kbd>Space</kbd> — pause/resume the active platform's bots (when not typing).
- <kbd>Cmd/Ctrl</kbd> + <kbd>K</kbd> — focus the game PIN field.
- <kbd>Esc</kbd> — close Settings/Help.

---

## Quick start

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # type-check + static bundle in dist/
npm run preview   # serve dist/ locally
```

Node 18+ is recommended. `npm run build` runs `tsc --noEmit` first, so a type error fails the build.

### Deploy to GitHub Pages

1. Push the repository to GitHub.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. The included workflow (`.github/workflows/deploy.yml`) builds with `GITHUB_PAGES=true`; Vite derives the base path from `GITHUB_REPOSITORY`, so any repository name works.
4. For a custom base path, set `BASE_PATH=/my/path/` in the build environment.

Manual deploy is also available:

```bash
npm run build
npm run deploy      # gh-pages -d dist (requires the gh-pages package and a git remote)
```

For a user/org page (`<user>.github.io`) build without `GITHUB_PAGES` or set `BASE_PATH=/`.

---

## CORS proxy

Almost every live quiz API omits CORS headers for third-party origins. Direct browser calls will fail unless you supply a proxy in **Settings → CORS proxy**. A static GitHub Pages app cannot avoid this: the browser refuses to read the response before the app sees it.

The repo includes a one-time Cloudflare Worker relay in [`relay/`](relay/README.md). Deploy it with `npx wrangler deploy`, then paste its URL into Settings:

```
https://quizforge-relay.<your-subdomain>.workers.dev/?url={url}
```

The app supports two proxy styles:

- **Template style:** `https://proxy.example/?url={url}` → the target is URL-encoded into the template.
- **Prefix style:** `https://proxy.example/` → requests become `https://proxy.example/https://kahoot.it/...`

The included Worker accepts both.

### Preconfigure the relay without putting it in the repo

Set the repository secret `VITE_RELAY_URL` to the Worker URL:

```bash
gh secret set VITE_RELAY_URL --body 'https://<worker>.workers.dev/?url={url}'
```

The build reads it and every fresh browser starts with the proxy configured. The
secret is not in the source tree, but the URL is still baked into the public JS
bundle — a browser must know it. The Worker's origin lock is what stops other
sites from using it; a determined script can still copy the URL, so keep
Cloudflare-side rate limits in mind.

For **Kahoot** the proxy must also forward the `x-kahoot-session-token` response header (otherwise the live token cannot be read). The included Worker exposes that header.

For **Gimkit** the proxy must allow the `gimkit.com` REST calls. The included Worker also proxies the Blueboat WebSocket and rewrites `Origin` to the target host.

WebSockets are routed through the same proxy (`wss://` is sent as `https://` and the relay performs the 101 upgrade). Both template and prefix forms work with the included Worker; a generic prefix proxy that cannot upgrade will not carry WebSockets.

---

## Platform coverage

This is deliberately conservative: unsupported capabilities are marked `off` in the UI and the adapter returns an honest empty result.

| Platform | Join | Extract key | Auto-answer | Roster | Score write | Cosmetic | Lag |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Kahoot** | live CometD | live: no key; challenge PINs: yes | live: answer id 45 | via packets | no | no | yes |
| **Blooket** | Firebase REST | game metadata + question shapes | manual (no live push) | yes | yes | yes (blook) | yes |
| **Quizlet** | no (private socket) | set pages only (numeric set id/URL) | no | no | no | no | unauthenticated probes |
| **Gimkit** | live Blueboat | no player-facing key | submits answer ids | no | no | no | matchmaker |
| **Quizizz** | best-effort `_api` | yes, with internal roomHash | manual (socket undecoded) | best-effort | no | no | yes |
| **Nearpod** | verified student REST | no participant key | no | no | no | no | yes |
| **Mentimeter** | identifier API | no key (presenter-revealed) | submits a chosen response | no | no | no | identifier/vote |

Deep protocol notes, packet shapes and failure modes: [`docs/PROTOCOLS.md`](docs/PROTOCOLS.md).

### The short version per platform

- **Kahoot** — full `/reserve/session` → XOR token challenge → CometD handshake/connect → `/service/controller` login → `/service/player` question packets → answer packet `45`. The token challenge uses `new Function`, so a strict CSP blocks it; the token header also needs a proxy.
- **Blooket** — `api.blooket.com` REST plus Firebase paths (`/api/firebase/join`, `/api/firebase/answer`, `/api/firebase/players`, `/api/firebase/setval` for score/cosmetic). No leave endpoint exists. Live question push is Firebase-SDK-bound, so auto-answer is off and answers are sent by manual broadcast.
- **Quizlet** — public set pages are scraped for term/definition pairs (numeric set id or `quizlet.com/...` URL). Live join is a cookie-authenticated private socket and is **not** offered.
- **Gimkit** — real join: scrape `int:jid`, StegCloak `clientType`, `/api/matchmaker/find-info-from-code`, `/api/matchmaker/join`, then Blueboat Socket.IO EIO=3 with msgpack `blueboat_JOIN_ROOM` and 25 s heartbeats. Correct answers are server-side, so "correct" mode falls back to a random answer. Colyseus rooms are refused explicitly.
- **Quizizz** — extraction via `GET /_api/main/game/{roomHash}` (`structure.options` + `structure.answer`). The short PIN maps to an internal `roomHash` only inside a joined client, so PIN-only extraction is unreliable. Live play uses an undecoded socket namespace, so auto-answer is off and join/answer REST is best-effort/manual.
- **Nearpod** — verified student flow: `POST hub.nearpod.com/session/valid_pin` → `POST /session/join` (pin, device_uid, ipad client) → `POST /datasync/lead` for the nickname. No participant-facing answer key; answers use `datasync/quiz` with the live slide index, which arrives only over the session socket, so auto-answer is off.
- **Mentimeter** — verified audience flow: `POST /core/identifier`, `GET /core/objects/vote_ids/{id}`, `POST /core/vote` with `X-Identifier`. Results are presenter-revealed; auto-answer submits a configured response, not a known-correct one.

---

## Architecture

```
src/
  types.ts                 shared domain types, HARD_BOT_LIMIT = 500
  App.tsx                  engine registry, tabs, settings, shortcuts
  core/
    botEngine.ts           spawn pool, answers, anti-kick, score/cosmetic hooks
    lagMachine.ts          rate limits, backpressure, live stats
    logger.ts              in-memory log store used by the console/exports
    nameGen.ts, storage.ts, util.ts, download.ts
  platforms/
    base.ts                PlatformAdapter / BotConnection / Flooder contracts
    http.ts                proxy-aware fetch helpers
    kahoot.ts              CometD + challenge token
    blooket.ts             REST + Firebase
    quizlet.ts             set-page scraper
    gimkit.ts              StegCloak + msgpack + Blueboat Socket.IO
    quizizz.ts             _api extractor + REST
    nearpod.ts             verified student REST (hub + datasync)
    mentimeter.ts          identifier + vote API
    specAdapter.ts         config-driven adapter for REST surfaces
    index.ts               registry/tab order
  components/              panels, modals, status bar, console, toasts
  hooks/useToasts.ts
  styles.css               dark responsive theme, no external assets
tools/
  probe.py                 dependency-free protocol probe
public/
  names.example.txt        sample bulk-paste list
docs/
  PROTOCOLS.md             reverse-engineering notes and packet shapes
```

### Adding a platform

1. Add the id to `PlatformId` and any defaults in `src/types.ts`.
2. Implement `PlatformAdapter` in `src/platforms/<id>.ts` (or configure `SpecAdapter`).
3. Register it in `src/platforms/index.ts`.
4. Set capability flags honestly. The UI disables join/lag based on them.

The engine treats every adapter identically: each bot gets an independent `BotConnection`, answers are scheduled per bot, and failures are isolated to the bot record.

---

## Safety and limits

- **Hard bot limit:** `HARD_BOT_LIMIT = 500`, enforced in `types.ts`, the engine's `start()` clamp and the UI.
- **Per-tab ceiling:** Settings → `maxBots` can lower the ceiling (1–500).
- **Lag safety gate:** the lag machine will not start without an explicit acknowledgement checkbox.
- **No hidden server:** everything runs in the browser; exports are generated locally.
- **No fake success:** unsupported operations return `false`/empty and are labelled in the UI. They are not silently simulated.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `GET ... -> 0` or CORS error | Set a CORS proxy in Settings. |
| Kahoot token missing | Proxy must expose `x-kahoot-session-token`. |
| Kahoot challenge blocked | CSP blocks `new Function`; host the app without strict CSP or use challenge PINs. |
| Gimkit socket closes before join | Blueboat rejected the browser `Origin`; use a WS relay or a permissive host. |
| Gimkit room joins but no questions | Questions arrive over Blueboat state; wait for `STATE_UPDATE`, or the room may be Colyseus. |
| Quizlet set returns 0 pairs | The page is login-gated or the class names changed. |
| Quizizz PIN returns no questions | Supply the internal `roomHash`, not the short join code. |
| Mentimeter returns 403 | The vote id expired or the proxy strips `X-Identifier`. |

## License

MIT. This project is not affiliated with any of the platforms named above. Platform names and marks belong to their owners.
