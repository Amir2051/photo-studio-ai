"""Loopback-only render bridge. Explicit configuration; never enables YouTube publishing."""
from __future__ import annotations
import hmac
import json
import sys
import subprocess
import mimetypes
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from bridge_runtime import load_runtime, configure_render_environment, load_manifest, valid_principal, strict_id, RuntimeConfigError
from job_store import JobStore
from media_util import safe_media_path, parse_range

MAX_BODY=512*1024
MIMES={".mp4":"video/mp4",".m4a":"audio/mp4",".mov":"video/quicktime"}
def create_server(cfg, render_module, jobs, store, address=None):
    class H(BaseHTTPRequestHandler):
        protocol_version="HTTP/1.1"
        def setup(self):
            super().setup()
            self.connection.settimeout(30)
        def _headers(self,code,ctype,length,extra=None):
            self.send_response(code)
            self.send_header("Content-Type",ctype)
            self.send_header("Content-Length",str(length))
            self.send_header("Connection","close")
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Content-Type-Options","nosniff")
            for k,v in (extra or {}).items(): self.send_header(k,str(v))
            self.end_headers()
            self.close_connection=True
        def _json(self,code,obj):
            b=json.dumps(obj,separators=(",",":")).encode()
            self._headers(code,"application/json; charset=utf-8",len(b))
            try:self.wfile.write(b)
            except (BrokenPipeError,ConnectionResetError):pass
        def _auth(self):
            return hmac.compare_digest(self.headers.get("authorization","").encode(),"Bearer ".encode()+cfg.bearer_key.encode())
        def _body(self):
            if self.headers.get("transfer-encoding"):return 400,None
            raw=self.headers.get("content-length")
            if raw is None or not raw.isdecimal():return 400,None
            n=int(raw)
            if n>MAX_BODY:return 413,None
            if not self.headers.get("content-type","").lower().startswith("application/json"):return 415,None
            def pairs(items):
                o={}
                for k,v in items:
                    if k in o:raise ValueError("duplicate keys")
                    o[k]=v
                return o
            try:
                b=self.rfile.read(n)
                obj=json.loads(b,object_pairs_hook=pairs,parse_constant=lambda _: (_ for _ in ()).throw(ValueError("invalid JSON")))
                if len(b)!=n or type(obj) is not dict:raise ValueError("invalid body")
                return 200,obj
            except (ValueError,OSError,UnicodeError):return 400,None
        def do_POST(self):
            if not self._auth():return self._json(401,{"error":"unauthorized"})
            status,body=self._body()
            if body is None:return self._json(status,{"error":"invalid request"})
            path=urlparse(self.path).path
            p=body.get("principal")
            if not valid_principal(p):return self._json(403,{"error":"invalid principal"})
            if path=="/tools/list_owner_assets":
                try: manifest=load_manifest(cfg.manifest)
                except RuntimeConfigError:return self._json(503,{"error":"asset authorization unavailable"})
                assets=manifest.get(p["tenant_id"],{}).get(p["owner_id"],{})
                def descriptor(asset):
                    try:
                        f=render_module.resolve_asset(p,asset,manifest,str(cfg.media))
                        ext=f.suffix.lower()
                        kind="audio" if ext in {".m4a",".aac",".mp3",".wav",".ogg"} else "image" if ext in {".png",".jpg",".jpeg"} else "video"
                        out={"asset_id":asset,"label":asset,"kind":kind,"mime":mimetypes.guess_type(f.name)[0] or "application/octet-stream"}
                        z=subprocess.run([cfg.ffprobe,"-v","error","-show_entries","format=duration:stream=codec_type,width,height","-of","json",str(f)],capture_output=True,text=True,timeout=2)
                        if z.returncode!=0:return None
                        info=json.loads(z.stdout)
                        if kind!="image":
                            dur=float(info.get("format",{}).get("duration",0))
                            if 0<dur<=14400:out["duration_s"]=dur
                            else:return None
                        stream=next((a for a in info.get("streams",[]) if a.get("codec_type")=="video"),{})
                        if type(stream.get("width")) is int:out["width"]=stream["width"]
                        if type(stream.get("height")) is int:out["height"]=stream["height"]
                        return out
                    except Exception:return None
                # Bound this discovery read; never expose owner paths or file names.
                with ThreadPoolExecutor(max_workers=4) as pool:
                    found=[a for a in pool.map(descriptor, sorted(assets)[:24]) if a is not None]
                return self._json(200,{"assets":found,"truncated":len(assets)>24})
            if path=="/tools/render_minu_project":
                if type(body.get("project")) is not dict:return self._json(400,{"error":"project required"})
                if body["project"].get("owner")!=p:return self._json(403,{"error":"owner mismatch"})
                try:manifest=load_manifest(cfg.manifest)
                except RuntimeConfigError:return self._json(503,{"error":"asset authorization unavailable"})
                try:
                    sub=render_module.submit_render(body["project"],p,manifest,str(cfg.media),str(cfg.output))
                    store.put(sub["job_id"],p["tenant_id"],p["owner_id"])
                except render_module.AuthzError:return self._json(403,{"error":"asset authorization failed"})
                except Exception:return self._json(422,{"error":"render request rejected"})
                return self._json(200,sub)
            if path=="/tools/get_job_status":
                jid=body.get("job_id")
                if not strict_id(jid):return self._json(400,{"error":"invalid job id"})
                try:owner=store.get(jid)
                except Exception:return self._json(503,{"error":"job store unavailable"})
                if owner is None:return self._json(404,{"error":"unknown job"})
                if owner!=(p["tenant_id"],p["owner_id"]):return self._json(403,{"error":"job not authorized"})
                try:return self._json(200,jobs.status(jid))
                except Exception:return self._json(404,{"error":"unknown job"})
            return self._json(404,{"error":"not found"})
        def do_GET(self):
            path=urlparse(self.path).path
            if path=="/health":return self._json(200,{"status":"ok","service":"minu-render-bridge","mode":cfg.mode})
            asset=path.startswith("/assets/")
            if not asset and not path.startswith("/media/"):return self._json(404,{"error":"not found"})
            if not self._auth():return self._json(401,{"error":"unauthorized"})
            t,o=self.headers.get("x-owner-tenant",""),self.headers.get("x-owner-id","")
            if not strict_id(t) or not strict_id(o):return self._json(401,{"error":"valid owner headers required"})
            name=path[len("/assets/"):] if asset else path[len("/media/"):]
            if asset:
                if not strict_id(name):return self._json(403,{"error":"invalid asset ID"})
                try:f=render_module.resolve_asset({"tenant_id":t,"owner_id":o},name,load_manifest(cfg.manifest),str(cfg.media))
                except RuntimeConfigError:return self._json(503,{"error":"asset authorization unavailable"})
                except Exception:return self._json(404,{"error":"asset not available"})
                if f.stat().st_size>256*1024*1024:return self._json(413,{"error":"Asset exceeds browser import limit"})
            else:
                f=safe_media_path(str(cfg.output),t,o,name)
                if f is None:return self._json(403,{"error":"invalid media name"})
            if not f.is_file():return self._json(404,{"error":"not found"})
            try:
                with f.open("rb") as fh:
                    import os
                    size=os.fstat(fh.fileno()).st_size
                    kind,span=parse_range(self.headers.get("range"),size)
                    common={"Accept-Ranges":"bytes"}
                    if kind=="unsat":
                        return self._headers(416,mimetypes.guess_type(f.name)[0] or "application/octet-stream",0,{"Content-Range":f"bytes */{size}",**common})
                    start,end=(span if kind=="ok" else (0,size-1))
                    length=max(0,end-start+1)
                    if kind=="ok":common["Content-Range"]=f"bytes {start}-{end}/{size}"
                    self._headers(206 if kind=="ok" else 200,mimetypes.guess_type(f.name)[0] or "application/octet-stream",length,common)
                    fh.seek(start)
                    remaining=length
                    while remaining:
                        block=fh.read(min(65536,remaining))
                        if not block:break
                        self.wfile.write(block)
                        remaining-=len(block)
            except (BrokenPipeError,ConnectionResetError,TimeoutError):pass
            except OSError:self.close_connection=True
        def log_message(self,*args):pass
    return ThreadingHTTPServer(address or ("127.0.0.1",cfg.port),H)

def main():
    try:cfg=load_runtime()
    except RuntimeConfigError as e:
        print("FATAL: "+str(e),file=sys.stderr);return 1
    configure_render_environment(cfg)
    sys.path.insert(0,str(cfg.plugin_root))
    sys.path.insert(0,str(Path(__file__).resolve().parent.parent/"validator"))
    import bridge_render
    from youtube_plugin import jobs
    store=JobStore(cfg.root/"job_owners.sqlite")
    server=create_server(cfg,bridge_render,jobs,store)
    print(f"BRIDGE_ENDPOINT_LISTENING 127.0.0.1:{cfg.port}",flush=True)
    server.serve_forever()
    return 0

if __name__=="__main__":sys.exit(main())
