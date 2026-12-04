// QuizForge relay — a small Cloudflare Worker that makes the static app usable.
//
// A browser cannot read most quiz APIs cross-origin, cannot read Kahoot's
// x-kahoot-session-token response header, and cannot set the Origin header on a
// WebSocket. This Worker forwards HTTP requests (including that header) and
// proxies the WebSocket upgrade for Kahoot/Gimkit.
//
// Accepted forms:
//   https://<worker>/?url=<encoded target URL>       (template style)
//   https://<worker>/https://kahoot.it/reserve/...   (prefix style)
//
// The Worker only answers the GitHub Pages origin and local dev origins, and
// only proxies the quiz hosts below. Deploy: see relay/README.md

const ALLOWED_SUFFIXES = [
  'kahoot.it',
  'blooket.com',
  'quizlet.com',
  'gimkit.com',
  'quizizz.com',
  'nearpod.com',
  'menti.com',
  'mentimeter.com',
];

const ALLOWED_ORIGINS = new Set([
  'https://meteoritecontentman-lab.github.io',
  'http://localhost:4173',
  'http://localhost:5173',
  'http://127.0.0.1:4173',
  'http://127.0.0.1:5173',
]);

function allowedHost(hostname) {
  return ALLOWED_SUFFIXES.some((s) => hostname === s || hostname.endsWith(`.${s}`));
}

function allowedOrigin(request) {
  const origin = request.headers.get('Origin');
  // No Origin means a non-browser client (curl, a server). The host allowlist
  // still applies; a browser Origin must be one of ours.
  return !origin || ALLOWED_ORIGINS.has(origin);
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  const headers = {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      request.headers.get('Access-Control-Request-Headers') ||
      'content-type, authorization, accept, npversion, subtype, real-subtype, x-identifier',
    'Access-Control-Expose-Headers': 'x-kahoot-session-token, content-type, content-length',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin) headers['Access-Control-Allow-Credentials'] = 'true';
  return headers;
}

function error(request, status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json', ...corsHeaders(request) },
  });
}

function targetFrom(requestUrl) {
  const queryTarget = requestUrl.searchParams.get('url');
  if (queryTarget) return queryTarget;

  // Prefix style: /https://host/path?query — the Worker's own query string is
  // actually the target's query string, so append it back.
  const raw = requestUrl.pathname.replace(/^\/+/, '');
  if (!raw) return '';
  const withQuery = raw + requestUrl.search;
  try {
    return decodeURIComponent(withQuery);
  } catch {
    return withQuery;
  }
}

export default {
  async fetch(request) {
    if (!allowedOrigin(request)) {
      return error(request, 403, 'origin not allowed');
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const requestUrl = new URL(request.url);

    // A plain visit to the Worker root is a health check, not a proxy call.
    if (requestUrl.pathname === '/' && !requestUrl.searchParams.get('url')) {
      return new Response('QuizForge relay is running. Use /?url=<encoded target>.', {
        status: 200,
        headers: { 'content-type': 'text/plain', ...corsHeaders(request) },
      });
    }

    const target = targetFrom(requestUrl);
    if (!target) return error(request, 400, 'missing target URL');

    let targetUrl;
    try {
      targetUrl = new URL(target);
    } catch {
      return error(request, 400, 'invalid target URL');
    }
    if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
      return error(request, 400, 'target must be http(s)');
    }
    if (!allowedHost(targetUrl.hostname)) {
      return error(request, 403, `host not allowed: ${targetUrl.hostname}`);
    }

    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.delete('referer');
    headers.set('origin', targetUrl.origin);

    const upgrade = (request.headers.get('Upgrade') || '').toLowerCase();
    if (upgrade === 'websocket') {
      // Cloudflare upgrades the upstream fetch and hands back its socket.
      const upstream = await fetch(targetUrl.toString(), { headers, method: 'GET' });
      if (!upstream.webSocket) {
        return error(request, 502, 'upstream did not accept the WebSocket upgrade');
      }
      return new Response(null, { status: 101, webSocket: upstream.webSocket });
    }

    const body =
      request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : await request.arrayBuffer();

    const upstream = await fetch(targetUrl.toString(), {
      method: request.method,
      headers,
      body,
      redirect: 'follow',
    });

    const out = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(corsHeaders(request))) out.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
