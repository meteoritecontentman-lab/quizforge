# QuizForge relay (optional, one-time deploy)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/meteoritecontentman-lab/quizforge/tree/main/relay)

GitHub Pages is static, so the browser talks to quiz APIs directly. Those APIs
do not send CORS headers, and Kahoot does not expose `x-kahoot-session-token` to
a third-party origin. This Worker fixes both, and it proxies the WebSocket
upgrade for Kahoot and Gimkit.

It is only a transport: it does not store data, join games or answer questions.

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
