"""Operator-only registration of an explicit local asset to one verified principal."""
from __future__ import annotations
import argparse
import fcntl
import hashlib
import os
import json
import stat
import tempfile
from pathlib import Path
from bridge_runtime import load_runtime, load_manifest, strict_id, MEDIA_EXTENSIONS, MAX_MANIFEST_BYTES, RuntimeConfigError

MAX_BYTES = 256 * 1024 * 1024

def register(cfg, tenant, owner, asset, source):
    if not all(strict_id(x) for x in (tenant, owner, asset)):
        raise RuntimeConfigError("Invalid tenant, owner, or asset ID")
    src = Path(source)
    if not src.is_absolute() or src.resolve() != src or src.is_symlink() or src.suffix.lower() not in MEDIA_EXTENSIONS:
        raise RuntimeConfigError("Explicit absolute regular media file required")
    lockpath=cfg.root/"manifest.lock"
    fd=os.open(lockpath,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"rb+") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        manifest=load_manifest(cfg.manifest)
        assets=manifest.setdefault(tenant,{}).setdefault(owner,{})
        if asset in assets: raise RuntimeConfigError("Asset ID already registered; no overwrite")
        dest=cfg.media/tenant/owner
        for directory in (dest.parent,dest):
            directory.mkdir(mode=0o700,exist_ok=True)
            if directory.resolve()!=directory or directory.is_symlink() or not directory.is_dir() or stat.S_IMODE(directory.stat().st_mode)&0o077:
                raise RuntimeConfigError("Unsafe asset directory")
        name=asset+src.suffix.lower()
        target=dest/name
        if target.exists() or target.is_symlink():raise RuntimeConfigError("Asset file already exists; no overwrite")
        digest=hashlib.sha256();size=0;tmp=None;mtmp=None;created=False;published=False
        try:
            sfd=os.open(src,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            with os.fdopen(sfd,"rb") as f:
                st=os.fstat(f.fileno())
                if not stat.S_ISREG(st.st_mode) or not 0<st.st_size<=MAX_BYTES:raise RuntimeConfigError("Source must be a nonempty regular file, maximum 256 MiB")
                with tempfile.NamedTemporaryFile(dir=dest,prefix=".asset-",delete=False) as out:
                    tmp=Path(out.name)
                    while chunk:=f.read(1024*1024):
                        size+=len(chunk)
                        if size>MAX_BYTES:raise RuntimeConfigError("Source exceeds 256 MiB")
                        digest.update(chunk);out.write(chunk)
                    out.flush();os.fsync(out.fileno())
            if size!=st.st_size or not size:raise RuntimeConfigError("Source changed during copy")
            assets[asset]=name
            encoded=json.dumps(manifest,separators=(",",":"),sort_keys=True).encode()
            if len(encoded)>MAX_MANIFEST_BYTES:raise RuntimeConfigError("Manifest size limit exceeded")
            with tempfile.NamedTemporaryFile(dir=cfg.manifest.parent,prefix=".manifest-",delete=False) as out:
                mtmp=Path(out.name);out.write(encoded);out.flush();os.fsync(out.fileno())
            os.link(tmp,target,follow_symlinks=False);created=True
            dfd=os.open(dest,os.O_RDONLY|os.O_DIRECTORY);os.fsync(dfd);os.close(dfd)
            os.replace(mtmp,cfg.manifest);published=True
            dfd=os.open(cfg.manifest.parent,os.O_RDONLY|os.O_DIRECTORY);os.fsync(dfd);os.close(dfd)
            return {"asset_id":asset,"bytes":size,"sha256":digest.hexdigest()}
        finally:
            if created and not published:target.unlink(missing_ok=True)
            for p in (tmp,mtmp):
                if p:p.unlink(missing_ok=True)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for label in ("tenant","owner","asset","source"):p.add_argument("--"+label,required=True)
    a=p.parse_args()
    try:print(json.dumps(register(load_runtime(),a.tenant,a.owner,a.asset,a.source)))
    except (RuntimeConfigError,OSError):p.exit(1,"Registration rejected; verify operator authorization, file and runtime configuration.\n")
