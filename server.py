#!/usr/bin/env python3
"""Dev server for prism-web.

- Serves ./web with HTTP Range support (CheerpJ requires it; stock http.server lacks it).
- /relay/<host-key>/<path> streams files from the few upstream hosts that send no CORS
  headers. It is a pass-through: nothing is cached or stored on this machine, so the
  bytes go straight from Mojang/Maven to the user's browser.
- POST /log prints a line to this terminal, so the page can report progress here.

Usage: python3 server.py [port]   (default 8000)
"""
import http.server
import os
import re
import shutil
import sys
import urllib.error
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")

RELAY = {
    "libraries": "https://libraries.minecraft.net/",
    "resources": "https://resources.download.minecraft.net/",
    "maven": "https://repo1.maven.org/maven2/",
    # Minecraft account API: no CORS. Carries the user's Xbox/Minecraft tokens, so
    # it is forwarded verbatim and never logged (log lines only show the path).
    "mcapi": "https://api.minecraftservices.com/",
    # Session server: profile lookups (skins) and joining online servers. Same
    # handling as mcapi, since joins carry the Minecraft token.
    "session": "https://sessionserver.mojang.com/",
}
# Hosts where the relay forwards auth headers and request bodies.
API_RELAYS = {"mcapi", "session"}
SAFE_PATH = re.compile(r"^[A-Za-z0-9._\-/+]+$")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".so": "application/octet-stream",
        ".wasm": "application/wasm",
        ".jar": "application/java-archive",
    }

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Keep the terminal readable: only log errors and relay traffic.
        msg = fmt % args
        if self.path.startswith("/relay/") or " 4" in msg or " 5" in msg:
            sys.stderr.write(f"[http] {msg}\n")

    # ---- /log -----------------------------------------------------------
    def do_POST(self):
        if self.path.startswith("/relay/"):
            return self.relay(method="POST")
        if self.path != "/log":
            self.send_error(404)
            return
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(min(n, 65536)).decode("utf-8", "replace")
        print(f"[page] {body}", flush=True)
        self.send_response(204)
        self.end_headers()

    # ---- GET ------------------------------------------------------------
    def do_GET(self):
        if self.path.startswith("/relay/"):
            return self.relay()
        return self.serve_static(head=False)

    def do_HEAD(self):
        return self.serve_static(head=True)

    def relay(self, method="GET"):
        _, _, key, rest = self.path.split("/", 3) if self.path.count("/") >= 3 else ("", "", "", "")
        rest, _, query = rest.partition("?")
        if key not in RELAY or not SAFE_PATH.match(rest) or ".." in rest:
            self.send_error(400, "bad relay path")
            return
        is_api = key in API_RELAYS
        if method != "GET" and not is_api:
            self.send_error(405)
            return
        url = RELAY[key] + rest + ("?" + query if query and is_api else "")
        headers = {"User-Agent": "prism-web-dev-relay/0.1"}
        body = None
        if is_api:
            for h in ("Authorization", "Content-Type", "Accept"):
                if self.headers.get(h):
                    headers[h] = self.headers[h]
            if method == "POST":
                body = self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 1 << 20))
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            up = urllib.request.urlopen(req, timeout=60)
            status = 200
        except urllib.error.HTTPError as e:
            if not is_api:
                self.send_error(e.code, f"upstream {e.code}")
                return
            up, status = e, e.code  # pass API error bodies through: they explain the failure
        except (urllib.error.URLError, TimeoutError) as e:
            self.send_error(502, f"upstream error: {e}")
            return
        with up:
            self.send_response(status)
            self.send_header("Content-Type", up.headers.get("Content-Type", "application/octet-stream"))
            if up.headers.get("Content-Length"):
                self.send_header("Content-Length", up.headers["Content-Length"])
            self.end_headers()
            shutil.copyfileobj(up, self.wfile, 256 * 1024)

    def serve_static(self, head):
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            path = os.path.join(path, "index.html")
        if not os.path.isfile(path):
            self.send_error(404)
            return
        size = os.path.getsize(path)
        ctype = self.guess_type(path)
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        status = 200
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)$", rng.strip())
            if not m or (m.group(1) == "" and m.group(2) == ""):
                self.send_error(416)
                return
            if m.group(1) == "":  # suffix range: last N bytes
                start = max(0, size - int(m.group(2)))
            else:
                start = int(m.group(1))
                if m.group(2):
                    end = min(int(m.group(2)), size - 1)
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
            status = 206
        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head:
            return
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(remaining, 256 * 1024))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"prism-web dev server on http://localhost:{port}/", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
