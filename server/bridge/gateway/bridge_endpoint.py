"""Isolated bearer-protected bridge endpoint — 127.0.0.1 ONLY (reached from Acer via SSH
local-forward; never exposed on the LAN). Additive: render_endpoint.py is left untouched.

Adds over the earlier stub: durable atomic job->owner ownership (SQLite JobStore, survives
restart + concurrency-safe) and owner-scoped, traversal-safe byte-range /media (206/416).
Wraps the plugin's real bridge_render.submit_render + jobs against the ISOLATED data dir."""
import json
import os
import sys
from pathlib import Path

ROOT = Path("/home/USER/minu-yt-bridge")
RT = ROOT / "runtime"
os.environ.update({
    "YTP_ENV_FILE": str(RT / "empty.env"),
    "DATA_DIR": str(RT / "data"),
    "MEDIA_ROOTS": str(RT / "media"),
    "FFMPEG_BINARY": "/usr/bin/ffmpeg",
    "FFPROBE_BINARY": "/usr/bin/ffprobe",
})
sys.path.insert(0, str(ROOT / "validator"))
sys.path.insert(0, str(ROOT / "gateway"))
import bridge_render as br  # noqa: E402
from youtube_plugin import jobs  # noqa: E402
from job_store import JobStore  # noqa: E402
from media_util import safe_media_path, parse_range  # noqa: E402
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402
from urllib.parse import urlparse  # noqa: E402

KEY = os.environ.get("PLUGIN_API_KEY", "SECRET-KEY")
MEDIA, OUT = str(RT / "media"), str(RT / "out")
MANIFEST = {"tenant-demo": {"owner-example-demo": {"clip-a": "clip-a.mp4", "clip-b": "clip-b.mp4", "music-x": "music-x.m4a"}}}
MIMES = {".mp4": "video/mp4", ".m4a": "audio/mp4", ".mov": "video/quicktime"}
STORE = JobStore(RT / "job_owners.sqlite")


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"  # frame responses with content-length so undici (Node fetch) doesn't stall

    def _json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(b)

    def _auth(self):
        return self.headers.get("authorization") == "Bearer " + KEY

    def do_POST(self):
        if not self._auth():
            return self._json(401, {"error": "unauthorized"})
        n = int(self.headers.get("content-length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        path = urlparse(self.path).path
        if path == "/tools/render_minu_project":
            try:
                sub = br.submit_render(body["project"], body["principal"], MANIFEST, MEDIA, OUT)
            except br.AuthzError as e:
                return self._json(403, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                return self._json(422, {"error": str(e)})
            p = body["principal"]
            STORE.put(sub["job_id"], p["tenant_id"], p["owner_id"])  # durable + atomic
            return self._json(200, sub)
        if path == "/tools/get_job_status":
            jid = body.get("job_id", "")
            p = body.get("principal") or {}
            caller = (p.get("tenant_id"), p.get("owner_id"))
            owner = STORE.get(jid)
            if owner is None:
                return self._json(404, {"error": "unknown job"})
            if owner != caller:
                return self._json(403, {"error": "job belongs to another owner"})
            try:
                return self._json(200, jobs.status(jid))
            except Exception as e:  # noqa: BLE001
                return self._json(404, {"error": str(e)})
        self._json(404, {"error": "not found"})

    def do_GET(self):
        path = urlparse(self.path).path
        if not path.startswith("/media/"):
            return self._json(404, {"error": "not found"})
        if not self._auth():
            return self._json(401, {"error": "unauthorized"})
        tenant = self.headers.get("x-owner-tenant", "")
        owner = self.headers.get("x-owner-id", "")
        if not tenant or not owner:
            return self._json(401, {"error": "owner headers required"})
        f = safe_media_path(OUT, tenant, owner, path[len("/media/"):])
        if f is None:
            return self._json(403, {"error": "invalid media name"})
        if not f.is_file():
            return self._json(404, {"error": "not found"})
        size = f.stat().st_size
        ctype = MIMES.get(f.suffix, "application/octet-stream")
        kind, span = parse_range(self.headers.get("range"), size)
        if kind == "unsat":
            self.send_response(416)
            self.send_header("content-range", f"bytes */{size}")
            self.send_header("connection", "close")
            self.end_headers()
            return
        if kind == "ok":
            start, end = span
            length = end - start + 1
            self.send_response(206)
            self.send_header("content-type", ctype)
            self.send_header("accept-ranges", "bytes")
            self.send_header("content-range", f"bytes {start}-{end}/{size}")
            self.send_header("content-length", str(length))
            self.send_header("connection", "close")
            self.end_headers()
            with f.open("rb") as fh:
                fh.seek(start)
                self.wfile.write(fh.read(length))
            return
        self.send_response(200)
        self.send_header("content-type", ctype)
        self.send_header("accept-ranges", "bytes")
        self.send_header("content-length", str(size))
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(f.read_bytes())

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    print("BRIDGE_ENDPOINT_LISTENING 127.0.0.1:8792", flush=True)
    ThreadingHTTPServer(("127.0.0.1", 8792), H).serve_forever()
