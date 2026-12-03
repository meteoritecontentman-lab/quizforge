#!/usr/bin/env python3
"""QuizForge protocol probe.

Dependency-free (Python 3.9+) smoke test for the endpoints the adapters use.
It never joins a game, answers a question or sends a vote; it only inspects
public metadata responses so you can see whether a reverse-engineered path still
has the expected shape after a platform update.

Usage:
    python3 tools/probe.py kahoot 123456
    python3 tools/probe.py blooket ABC123
    python3 tools/probe.py quizlet 123456789
    python3 tools/probe.py gimkit 123456
    python3 tools/probe.py quizizz <roomHash>
    python3 tools/probe.py nearpod ABCDE
    python3 tools/probe.py mentimeter 12345678
    python3 tools/probe.py all 123456 --proxy https://proxy.example/

Proxy forms supported: https://proxy.example/ (prefix) or
https://proxy.example/?url={url} (template).

On a machine without a CA bundle (common with python.org macOS builds), pass
--insecure to skip TLS verification for this diagnostic only.
"""

from __future__ import annotations

import argparse
import json
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
)
TIMEOUT = 15

try:  # Use a CA bundle when certifi is available (common on macOS installs).
    import certifi

    SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
except Exception:  # noqa: BLE001
    SSL_CONTEXT = ssl.create_default_context()


def proxied(url: str, proxy: str) -> str:
    if not proxy:
        return url
    if "{url}" in proxy:
        return proxy.replace("{url}", urllib.parse.quote(url, safe=""))
    return f"{proxy.rstrip('/')}/{url}"


def request(
    url: str,
    *,
    proxy: str = "",
    method: str = "GET",
    body: Any = None,
    form: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    data = None
    hdrs = {"User-Agent": UA, "Accept": "application/json, text/html;q=0.9,*/*;q=0.8"}
    if headers:
        hdrs.update(headers)
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        hdrs["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(proxied(url, proxy), data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT, context=SSL_CONTEXT) as res:
            return res.status, dict(res.headers), res.read()
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers), err.read()
    except Exception as err:  # noqa: BLE001 - probe reports, never raises
        return 0, {}, str(err).encode()


def snippet(raw: bytes, limit: int = 900) -> str:
    text = raw.decode("utf-8", "replace")
    try:
        parsed = json.loads(text)
        text = json.dumps(parsed, indent=2)[:limit]
    except json.JSONDecodeError:
        text = re.sub(r"\s+", " ", text)[:limit]
    return text


def show(name: str, status: int, headers: dict[str, str], raw: bytes) -> None:
    print(f"\n=== {name} ===")
    print(f"status: {status or 'network error'}")
    interesting = {
        k: v
        for k, v in headers.items()
        if k.lower()
        in {
            "content-type",
            "x-kahoot-session-token",
            "access-control-allow-origin",
            "set-cookie",
            "location",
            "server",
        }
    }
    if interesting:
        print("headers:", json.dumps(interesting, indent=2))
    print("body:", snippet(raw))


def probe_kahoot(pin: str, proxy: str) -> None:
    url = f"https://kahoot.it/reserve/session/{pin}/?{int(__import__('time').time() * 1000)}"
    status, headers, raw = request(url, proxy=proxy)
    show("Kahoot reserve/session", status, headers, raw)
    token = next((v for k, v in headers.items() if k.lower() == "x-kahoot-session-token"), "")
    print(f"session token header: {'present' if token else 'MISSING (proxy must forward it)'}")
    try:
        body = json.loads(raw)
        challenge = body.get("challenge")
        if isinstance(challenge, str):
            print(f"challenge: {len(challenge)} chars, starts {challenge[:60]!r}")
    except Exception:  # noqa: BLE001
        pass


def probe_blooket(pin: str, proxy: str) -> None:
    status, headers, raw = request(
        f"https://api.blooket.com/api/games?gameId={pin}", proxy=proxy
    )
    show("Blooket games", status, headers, raw)


def probe_quizlet(pin: str, proxy: str) -> None:
    target = pin
    if not pin.isdigit():
        match = re.search(r"quizlet\.com/(?:[a-z]{2}/)?(\d{4,12})", pin)
        if not match:
            print("Quizlet needs a numeric set id or a quizlet.com set URL.")
            return
        target = match.group(1)
    status, headers, raw = request(f"https://quizlet.com/{target}", proxy=proxy)
    show("Quizlet set page", status, headers, raw)
    text = raw.decode("utf-8", "replace")
    print(
        "SetPageTerm-content blocks:",
        len(re.findall(r"SetPageTerm-content", text)),
    )
    print("TermText blocks:", len(re.findall(r"TermText", text)))


def probe_gimkit(pin: str, proxy: str) -> None:
    status, headers, raw = request(
        "https://www.gimkit.com/api/matchmaker/find-info-from-code",
        proxy=proxy,
        method="POST",
        body={"code": pin},
    )
    show("Gimkit find-info-from-code", status, headers, raw)
    jid_status, jid_headers, jid_raw = request("https://www.gimkit.com/join", proxy=proxy)
    html = jid_raw.decode("utf-8", "replace")
    meta = re.search(
        r"<meta[^>]+property=[\"']int:jid[\"'][^>]+content=[\"']([^\"']+)[\"']", html
    )
    show("Gimkit /join", jid_status, jid_headers, b"<html omitted>" if html else b"")
    print("int:jid meta:", "present" if meta else "MISSING (client update?)")
    if meta:
        print("jid length:", len(meta.group(1)), "(stored reversed)")


def probe_quizizz(room_hash: str, proxy: str) -> None:
    status, headers, raw = request(
        f"https://quizizz.com/_api/main/game/{room_hash}", proxy=proxy
    )
    show("Quizizz _api/main/game", status, headers, raw)
    try:
        body = json.loads(raw)
        questions = body.get("data", {}).get("questions", [])
        print("questions:", len(questions))
        if questions:
            first = questions[0]
            structure = first.get("structure", {})
            print("first _id:", first.get("_id"))
            print("answer type:", type(structure.get("answer")).__name__)
            print("options:", len(structure.get("options", [])))
    except Exception:  # noqa: BLE001
        pass


def probe_nearpod(pin: str, proxy: str) -> None:
    client = {"npversion": "8.4.1", "subtype": "html", "real-subtype": "web-client"}
    status, headers, raw = request(
        "https://hub.nearpod.com/session/valid_pin",
        proxy=proxy,
        method="POST",
        form={"pincode": pin, "language": "en"},
        headers=client,
    )
    show("Nearpod valid_pin", status, headers, raw)
    try:
        body = json.loads(raw)
        code = body.get("error_code")
        print("error_code:", code, "(0 = live session)")
        if code != 0:
            print("message:", body.get("message"))
    except Exception:  # noqa: BLE001
        pass

    status, headers, raw = request(
        f"https://hub.nearpod.com/session/{urllib.parse.quote(pin)}",
        proxy=proxy,
        headers=client,
    )
    show("Nearpod session descriptor", status, headers, raw)


def probe_mentimeter(vote_id: str, proxy: str) -> None:
    status, headers, raw = request(
        f"https://www.menti.com/core/objects/vote_ids/{vote_id}", proxy=proxy
    )
    show("Mentimeter vote_ids", status, headers, raw)
    try:
        body = json.loads(raw)
        questions = body.get("questions", [])
        print("questions:", len(questions))
        print("pace.active:", body.get("pace", {}).get("active"))
        if questions:
            q = questions[0]
            print("first type:", q.get("type"))
            print("first vote_key:", q.get("vote_key"))
            print("choices:", len(q.get("choices", [])))
    except Exception:  # noqa: BLE001
        pass


PROBES = {
    "kahoot": probe_kahoot,
    "blooket": probe_blooket,
    "quizlet": probe_quizlet,
    "gimkit": probe_gimkit,
    "quizizz": probe_quizizz,
    "nearpod": probe_nearpod,
    "mentimeter": probe_mentimeter,
}


def main() -> int:
    global SSL_CONTEXT
    parser = argparse.ArgumentParser(description="Probe QuizForge platform endpoints.")
    parser.add_argument("platform", choices=[*PROBES, "all"])
    parser.add_argument("id", help="PIN, game id, roomHash, vote id or Quizlet set URL")
    parser.add_argument("--proxy", default="", help="CORS proxy prefix or {url} template")
    parser.add_argument(
        "--insecure",
        action="store_true",
        help="skip TLS certificate verification (use only on a trusted network)",
    )
    args = parser.parse_args()
    if args.insecure:
        SSL_CONTEXT = ssl._create_unverified_context()

    targets = PROBES if args.platform == "all" else {args.platform: PROBES[args.platform]}
    for name, fn in targets.items():
        try:
            fn(args.id, args.proxy)
        except Exception as err:  # noqa: BLE001
            print(f"\n=== {name} ===\nfailed: {err}")
    print("\nReminder: these are private client endpoints and may change at any time.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
