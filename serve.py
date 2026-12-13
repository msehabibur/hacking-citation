#!/usr/bin/env python3
"""
Local server for the Independent Citation Report app.

It does two things:
  1. Serves the static app files (index.html, js/, css/).
  2. Exposes a same-origin proxy at /proxy?url=<encoded-url> that fetches the
     target URL SERVER-SIDE (from your own machine / home IP) and returns it
     with permissive CORS headers.

Why this matters: a static page cannot fetch Google Scholar directly (no CORS
+ Google blocks bots). Public proxies are unreliable. This local proxy fetches
Scholar from YOUR residential IP — which Google already trusts — so the plain
"paste the URL" flow works reliably, with no third-party service and no key.

Usage:  python3 serve.py [port]        (default port 8080)
Stop:   Ctrl+C
"""
import sys
import os
import re
import urllib.parse
import urllib.request
import urllib.error
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

SCHOLAR_HOST_RE = re.compile(r"^scholar\.google\.(com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$")

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
ROOT = os.path.dirname(os.path.abspath(__file__))

BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):
        # Quieter logging; keep only the essentials.
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def end_headers(self):
        # Never cache app files, so edits/updates always load fresh (no need
        # to hard-refresh). Applies to static files and the /proxy response.
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def do_GET(self):
        if self.path.startswith("/proxy"):
            return self.handle_proxy()
        return super().do_GET()

    def handle_proxy(self):
        query = urllib.parse.urlparse(self.path).query
        params = urllib.parse.parse_qs(query)
        target = (params.get("url") or [None])[0]
        if not target:
            self.send_error(400, "missing url parameter")
            return
        parsed = urllib.parse.urlparse(target)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in ("http", "https") or parsed.username or parsed.password:
            self.send_error(403, "unsupported url scheme")
            return
        if not SCHOLAR_HOST_RE.match(host):
            self.send_error(403, "proxy only allows Google Scholar URLs")
            return
        try:
            req = urllib.request.Request(target, headers=BROWSER_HEADERS)
            with urllib.request.urlopen(req, timeout=30) as resp:
                body = resp.read()
                ctype = resp.headers.get("Content-Type", "text/html; charset=utf-8")
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except urllib.error.HTTPError as e:
            self.send_response(200)  # surface upstream status in body, keep CORS
            self.send_header("Content-Type", "text/plain")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(("UPSTREAM_HTTP_%d" % e.code).encode())
        except Exception as e:  # noqa: BLE001
            self.send_response(502)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(("proxy error: %s" % e).encode())


if __name__ == "__main__":
    os.chdir(ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("Independent Citation Report running at http://localhost:%d/" % PORT)
    print("Built-in Scholar proxy active at /proxy  (fetches from your own IP).")
    print("Press Ctrl+C to stop.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server…")
        httpd.shutdown()
