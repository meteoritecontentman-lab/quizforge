# QuizForge relay (optional, one-time deploy)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/meteoritecontentman-lab/quizforge)

GitHub Pages is static, so the browser talks to quiz APIs directly. Those APIs
do not send CORS headers, and Kahoot does not expose `x-kahoot-session-token` to
a third-party origin. This Worker fixes both, and it proxies the WebSocket
upgrade for Kahoot and Gimkit.

It is only a transport: it does not store data, join games or answer questions.

## Both URL forms work

```
https://<worker>/?url=<encoded target>       (template)
https://<worker>/https://kahoot.it/reserve/  (prefix)
```

So either of these is valid in Settings:

```
https://quizforge-relay.<subdomain>.workers.dev/?url={url}
https://quizforge-relay.<subdomain>.workers.dev/
```

## Origin lock

The Worker only answers `https://meteoritecontentman-lab.github.io` and local
dev origins (`localhost:4173`, `localhost:5173`, `127.0.0.1`). Other websites get
`403 origin not allowed`, so they cannot hotlink your relay from a browser.
If your Pages domain changes, edit `ALLOWED_ORIGINS` in `worker.js` and redeploy.

This is not a secret: a URL the browser calls is visible in DevTools → Network.
The origin lock, the host allowlist and Cloudflare rate limits are the real
protections.

## Deploy

**One click:** use the Deploy to Cloudflare button above, authorize, and copy the
`*.workers.dev` URL it gives you.

**CLI:**

```bash
cd relay
npx wrangler login          # once
npx wrangler deploy
```

Wrangler prints a URL such as:

```
https://quizforge-relay.<your-subdomain>.workers.dev
```

Open QuizForge → **Settings → CORS proxy** and paste:

```
https://quizforge-relay.<your-subdomain>.workers.dev/?url={url}
```

The `{url}` placeholder is required. The status bar changes from **proxy none**
to **proxy set**.

## What it allows

Only these hosts are proxied:

`kahoot.it`, `blooket.com`, `quizlet.com`, `gimkit.com`, `quizizz.com`,
`nearpod.com`, `menti.com`, `mentimeter.com` (including subdomains).

Requests to anything else return `403`.

## Limits

- Cloudflare's free plan has daily request limits. Large bot pools are
  request-heavy; keep join delays realistic.
- WebSocket proxying needs the `{url}` template form. Prefix-style proxies
  cannot express a WebSocket target.
- The Worker rewrites `Origin` to the target host. If a platform adds another
  check (signed client token, device attestation), the relay still cannot bypass
  it; the adapter will report the failure instead of pretending to work.
- Use this only on games you host or are authorised to test.
