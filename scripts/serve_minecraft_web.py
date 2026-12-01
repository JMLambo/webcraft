#!/usr/bin/env python3
# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Serve a staged web build the way it should be hosted.

  * Compressed engine. classes263.wasm is 140 MB raw, ~31 MB gzipped, less with Brotli; the server
    worker is another 109 MB. Precompressed .br/.gz siblings are made once (--precompress) and sent
    with Content-Encoding to browsers that accept them. This is the biggest load-time win on a
    real connection; use the same files and headers with any CDN.
  * Share links. /play/<server> and /r/<world> return the game page with link-specific preview
    tags ("Join <server> on Minecraft Web"), so posts on X get a proper card. The page itself then
    rewrites the URL and joins the server (minecraft-web-shell.js).
  * /api/* answers 503 hosting_disabled until world hosting launches (hosting/api.py).

    python3 scripts/serve_minecraft_web.py --precompress            # once per build
    python3 scripts/serve_minecraft_web.py --port 8262 [--origin https://minecraft-web.example]

Python's http.server is fine for testing and small deployments; put a CDN in front for more.
"""
import argparse
import concurrent.futures
import email.utils
import gzip
import html
import http.server
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import threading
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "site")
COMPRESSIBLE = re.compile(r"\.(wasm|js|json|css|html|txt|teadbg|wgsl)$")
LINK = re.compile(r"^(?P<prefix>/(?:.*/)?)(?P<kind>play|r)/(?P<id>[^/?#]+)/?$")
TYPES = {".wasm": "application/wasm", ".js": "text/javascript", ".json": "application/json",
         ".css": "text/css", ".html": "text/html; charset=utf-8", ".png": "image/png",
         ".gz": "application/gzip", ".zst": "application/zstd", ".bin": "application/octet-stream",
         ".jar": "application/java-archive", ".zip": "application/zip", ".wgsl": "text/plain; charset=utf-8"}
LOCAL_CORS_ORIGIN_RE = re.compile(r"^http://(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$", re.IGNORECASE)

def _zstd_packer():
    try:
        import zstandard
        local = threading.local()
        def pack_zstd(data):
            cctx = getattr(local, "cctx", None)
            if cctx is None:
                cctx = zstandard.ZstdCompressor(level=19)
                local.cctx = cctx
            return cctx.compress(data)
        return pack_zstd
    except ImportError:
        pass
    try:
        from compression import zstd as stdlib_zstd
        return lambda d: stdlib_zstd.compress(d, level=19)
    except ImportError:
        pass
    zstd_bin = shutil.which("zstd")
    if zstd_bin:
        def pack_cli(data):
            proc = subprocess.run([zstd_bin, "-19", "-c"], input=data, capture_output=True, check=True)
            return proc.stdout
        return pack_cli
    return None

def precompress(web, brotli_quality=9, max_workers=None):
    try:
        import brotli
    except ImportError:
        brotli = None
    zstd_pack = _zstd_packer()
    packers = (
        (".gz", lambda d: gzip.compress(d, 9)),
        (".br", (lambda d: brotli.compress(d, quality=brotli_quality, lgwin=24)) if brotli else None),
        (".zst", zstd_pack),
    )
    root_abs = os.path.abspath(web)
    skip_root_meta = {"sounds.json", "pipelines.json", "version.json"}
    jobs = []
    for folder, _, files in os.walk(web, followlinks=False):
        is_root = os.path.abspath(folder) == root_abs
        for name in files:
            if is_root and name in skip_root_meta:
                continue
            path = os.path.join(folder, name)
            if not COMPRESSIBLE.search(name):
                continue
            try:
                st = os.stat(path)
            except OSError:
                continue
            if st.st_size < 1024:
                continue
            mtime = st.st_mtime
            for suffix, pack in packers:
                out = path + suffix
                if pack is None or (os.path.exists(out) and os.path.getmtime(out) >= mtime):
                    continue
                jobs.append((st.st_size, path, suffix, out, pack))
    if not jobs:
        return
    # Largest files first so multi-second wasm jobs start immediately across cores.
    jobs.sort(key=lambda item: (-item[0], item[1], item[2]))
    workers = max_workers or min(len(jobs), max(2, min(os.cpu_count() or 4, 8)))
    print_lock = threading.Lock()

    def run_job(job):
        _, path, suffix, out, pack = job
        with open(path, "rb") as handle:
            data = handle.read()
        packed = pack(data)
        part = out + ".part"
        with open(part, "wb") as handle:
            handle.write(packed)
        os.replace(part, out)
        with print_lock:
            print("  %-60s %8.1f MB -> %6.1f MB %s" % (
                os.path.relpath(path, web), len(data) / 1e6, len(packed) / 1e6, suffix), flush=True)

    if workers <= 1:
        for job in jobs:
            run_job(job)
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(run_job, job) for job in jobs]
            for fut in futures:
                fut.result()

def link_meta(page, kind, ident, origin, prefix):
    ident = urllib.parse.unquote(ident)[:200]
    title = ("Join %s on Minecraft Web" % ident) if kind == "play" else "Join this Minecraft Web world"
    description = "Open the link and you're in: Minecraft in your browser, no download."
    url = origin + prefix + kind + "/" + urllib.parse.quote(ident, safe="")
    image = origin + prefix + "minecraft-web-card.png"
    swaps = {
        r'(<meta property="og:title" content=")[^"]*'.encode(): title,
        r'(<meta name="twitter:title" content=")[^"]*'.encode(): title,
        r'(<meta property="og:description" content=")[^"]*'.encode(): description,
        r'(<meta name="twitter:description" content=")[^"]*'.encode(): description,
        r'(<meta property="og:image" content=")[^"]*'.encode(): image,
        r'(<meta name="twitter:image" content=")[^"]*'.encode(): image,
    }
    for pattern, value in swaps.items():
        page = re.sub(pattern, lambda m: m.group(1) + html.escape(value, quote=True).encode(), page, count=1)

    head = b'<head>\n\t<base href="%s" />\n\t<meta property="og:url" content="%s" />' % (
        html.escape(prefix, quote=True).encode(), html.escape(url, quote=True).encode())
    return page.replace(b"<head>", head, 1)

class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    origin = None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB, **kwargs)

    def send_response(self, code, message=None):
        self._status_code = code
        super().send_response(code, message)

    def public_origin(self):
        if self.origin:
            return self.origin
        host = re.sub(r"[^A-Za-z0-9.:\[\]-]", "", self.headers.get("Host", "localhost"))
        return "http://" + host

    def end_headers(self):
        req_path = urllib.parse.urlsplit(getattr(self, "path", "") or "").path
        if req_path.startswith("/objects/") and getattr(self, "_status_code", 200) in (200, 304):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def guess_type(self, path):
        return TYPES.get(os.path.splitext(path)[1], super().guess_type(path))

    def _send_mod_cors(self):
        origin = self.headers.get("Origin", "")
        if origin and LOCAL_CORS_ORIGIN_RE.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Mod-Filename")
            self.send_header("Access-Control-Max-Age", "600")

    def do_OPTIONS(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/mods" or path.startswith("/api/mods/"):
            self.send_response(204)
            self._send_mod_cors()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        self.send_error(405)
        return None

    def do_HEAD(self):
        path = urllib.parse.urlsplit(self.path).path
        link = LINK.match(path)
        if link:
            return self.share_page(link, head_only=True)
        if path in ("/", "/index.html"):
            return self.share_page(None, head_only=True)
        if self.send_encoded(path, head_only=True):
            return None
        if self.send_static_etag(path, head_only=True):
            return None
        return super().do_HEAD()

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/mods/status":
            return self.json(200, {"available": False, "offlineTranslator": True, "mode": "offline"}, cors=True)
        if path == "/wasm-profiles.json" and not os.path.isfile(self.translate_path(path)):
            return self.json(200, {"profiles": [{"id": "vanilla", "name": "vanilla", "clientWasm": "wasm-gc/classes263.wasm"}]})
        if path.startswith("/api/"):
            return self.json(503, {"error": "hosting_disabled"})
        link = LINK.match(path)
        if link:
            return self.share_page(link)
        if path in ("/", "/index.html"):
            return self.share_page(None)
        if self.send_encoded(path):
            return None
        if self.send_static_etag(path):
            return None
        return super().do_GET()

    def _etag(self, st, encoding=None):
        suffix = ("-" + encoding) if encoding else ""
        return '"%x-%x%s"' % (st.st_mtime_ns, st.st_size, suffix)

    def _if_none_match(self, etag):
        raw = self.headers.get("If-None-Match")
        if not raw:
            return False
        target = etag[2:] if etag.startswith("W/") else etag
        for token in raw.split(","):
            t = token.strip()
            if t == "*":
                return True
            if t.startswith("W/"):
                t = t[2:]
            if t == target:
                return True
        return False

    def _accepted_encodings(self):
        accept = self.headers.get("Accept-Encoding", "")
        out = set()
        for part in accept.split(","):
            segs = [s.strip().lower() for s in part.split(";")]
            enc = segs[0]
            if not enc:
                continue
            q = 1.0
            for s in segs[1:]:
                if s.startswith("q="):
                    try:
                        q = float(s[2:])
                    except ValueError:
                        q = 0.0
            if q > 0:
                out.add(enc)
        return out

    def _stream_file(self, path):
        with open(path, "rb") as handle:
            while True:
                chunk = handle.read(1 << 20)
                if not chunk:
                    break
                self.wfile.write(chunk)

    def send_static_etag(self, path, head_only=False):
        local = self.translate_path(path)
        if not os.path.isfile(local):
            return False
        st = os.stat(local)
        etag = self._etag(st)
        stamp = email.utils.formatdate(st.st_mtime, usegmt=True)
        inm = self.headers.get("If-None-Match")
        if self._if_none_match(etag) or (not inm and self.headers.get("If-Modified-Since") == stamp):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Last-Modified", stamp)
            if COMPRESSIBLE.search(local):
                self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return True
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(local))
        self.send_header("Content-Length", str(st.st_size))
        self.send_header("Last-Modified", stamp)
        self.send_header("ETag", etag)
        if COMPRESSIBLE.search(local):
            self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        if not head_only:
            self._stream_file(local)
        return True

    def json(self, status, data, cors=False):
        body = json.dumps(data).encode()
        self.send_response(status)
        if cors:
            self._send_mod_cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def share_page(self, link, head_only=False):
        index_path = os.path.join(WEB, "index.html")
        try:
            with open(index_path, "rb") as handle:
                page = handle.read()
        except OSError:
            self.send_error(404)
            return None
        if link:
            origin = self.public_origin()
            page = link_meta(page, link.group("kind"), link.group("id"), origin, link.group("prefix"))
        else:
            if b'content="minecraft-web-card.png"' not in page:
                if self.send_encoded("/index.html", head_only=head_only):
                    return None
                if self.send_static_etag("/index.html", head_only=head_only):
                    return None
            origin = self.public_origin()
            page = page.replace(b'content="minecraft-web-card.png"', b'content="%s/minecraft-web-card.png"' % origin.encode())
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        self.end_headers()
        if not head_only:
            self.wfile.write(page)

    def send_encoded(self, path, head_only=False):
        local = self.translate_path(path)
        if not COMPRESSIBLE.search(local):
            return False
        try:
            local_st = os.stat(local)
        except OSError:
            return False
        if not stat.S_ISREG(local_st.st_mode):
            return False
        accepted = self._accepted_encodings()
        local_mtime = local_st.st_mtime
        best = None
        for suffix, encoding in ((".br", "br"), (".zst", "zstd"), (".gz", "gzip")):
            if encoding not in accepted:
                continue
            packed = local + suffix
            try:
                st = os.stat(packed)
            except OSError:
                continue
            if not stat.S_ISREG(st.st_mode) or st.st_mtime < local_mtime or st.st_size >= local_st.st_size:
                continue
            if best is None or st.st_size < best[0]:
                best = (st.st_size, encoding, packed, st)
        if best is None:
            return False
        _, encoding, packed, st = best
        etag = self._etag(st, encoding)
        stamp = email.utils.formatdate(local_mtime, usegmt=True)
        inm = self.headers.get("If-None-Match")
        if self._if_none_match(etag) or (not inm and self.headers.get("If-Modified-Since") == stamp):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Last-Modified", stamp)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return True
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(local))
        self.send_header("Content-Encoding", encoding)
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(st.st_size))
        self.send_header("Last-Modified", stamp)
        self.send_header("ETag", etag)
        self.end_headers()
        if not head_only:
            self._stream_file(packed)
        return True

    def log_message(self, fmt, *args):
        if "--quiet" not in sys.argv:
            super().log_message(fmt, *args)

class QuietThreadingHTTPServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        _, exc, _ = sys.exc_info()
        if isinstance(exc, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError)):
            return
        super().handle_error(request, client_address)

Server = QuietThreadingHTTPServer

def main():
    global WEB
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--web", default=WEB)
    parser.add_argument("--port", type=int, default=8262)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--origin", help="public origin for preview tags, e.g. https://minecraft-web.example")
    parser.add_argument("--precompress", action="store_true", help="write .gz/.br files, then exit")
    parser.add_argument("--brotli-quality", type=int, default=9, choices=range(12), metavar="0-11",
                        help="with --precompress: Brotli quality (default 9; 11 makes the engine about 14%% "
                             "smaller and takes about 4 minutes)")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()
    WEB = os.path.abspath(args.web)
    if args.precompress:
        precompress(WEB, args.brotli_quality)
        return 0
    Handler.origin = args.origin.rstrip("/") if args.origin else None
    print("Minecraft Web on http://%s:%d/  (share links: /play/<server>)" % (args.bind, args.port))
    QuietThreadingHTTPServer((args.bind, args.port), Handler).serve_forever()
    return 0

if __name__ == "__main__":
    sys.exit(main())
