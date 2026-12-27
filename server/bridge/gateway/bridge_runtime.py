"""Explicit fail-closed runtime configuration for the versioned Minu bridge.
No deployment paths, fixture owners, API keys or plugin .env defaults are embedded.
"""
from __future__ import annotations
from dataclasses import dataclass
import json
import os
import re
import shutil
import stat
from pathlib import Path

ID = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
FILENAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")
MEDIA_EXTENSIONS = {".mp4",".mov",".mkv",".webm",".m4v",".m4a",".aac",".mp3",".wav",".ogg",".jpg",".jpeg",".png"}
MAX_MANIFEST_BYTES = 2 * 1024 * 1024

class RuntimeConfigError(RuntimeError):
    pass

def strict_id(value):
    return type(value) is str and ID.fullmatch(value) is not None

def valid_principal(p):
    return isinstance(p, dict) and set(p) == {"tenant_id", "owner_id"} and all(strict_id(p[k]) for k in p)

def regular_file(p):
    return p.is_file() and not p.is_symlink() and p.resolve() == p

def safe_absolute(value, name, directory=True):
    if not value or not isinstance(value, str):
        raise RuntimeConfigError(f"{name} is required")
    p = Path(value)
    if not p.is_absolute() or p.resolve() != p or p.is_symlink():
        raise RuntimeConfigError(f"{name} must be an absolute non-symlink path")
    if directory and not p.is_dir():
        raise RuntimeConfigError(f"{name} must exist as a directory")
    if not directory and not regular_file(p):
        raise RuntimeConfigError(f"{name} must exist as a regular file")
    return p

def validate_manifest(value):
    if type(value) is not dict:
        raise RuntimeConfigError("Asset manifest must be an object")
    for tenant, owners in value.items():
        if not strict_id(tenant) or type(owners) is not dict: raise RuntimeConfigError("Invalid manifest tenant")
        for owner, assets in owners.items():
            if not strict_id(owner) or type(assets) is not dict: raise RuntimeConfigError("Invalid manifest owner")
            for asset, name in assets.items():
                if not strict_id(asset) or type(name) is not str or not FILENAME.fullmatch(name) or ".." in name or Path(name).suffix.lower() not in MEDIA_EXTENSIONS:
                    raise RuntimeConfigError("Invalid manifest asset mapping")
    return value

def load_manifest(path: Path):
    if not regular_file(path) or path.stat().st_size > MAX_MANIFEST_BYTES:
        raise RuntimeConfigError("Asset manifest is missing or too large")
    if stat.S_IMODE(path.stat().st_mode) & 0o022:
        raise RuntimeConfigError("Asset manifest must not be group/world-writable")
    def no_duplicates(pairs):
        result={}
        for k,v in pairs:
            if k in result:raise RuntimeConfigError("Duplicate manifest entry")
            result[k]=v
        return result
    try:
        with path.open("rb") as f: raw=f.read(MAX_MANIFEST_BYTES+1)
        if len(raw)>MAX_MANIFEST_BYTES:raise RuntimeConfigError("Asset manifest is too large")
        return validate_manifest(json.loads(raw,object_pairs_hook=no_duplicates))
    except (OSError, UnicodeError, ValueError) as e:
        raise RuntimeConfigError("Invalid asset manifest JSON") from e

@dataclass(frozen=True)
class Runtime:
    mode: str
    root: Path
    plugin_root: Path
    manifest: Path
    media: Path
    output: Path
    data: Path
    empty_env: Path
    bearer_key: str
    port: int
    ffmpeg: str
    ffprobe: str

def load_runtime(env=None):
    e=os.environ if env is None else env
    mode=e.get("MINU_BRIDGE_MODE")
    if mode not in ("test","production"):
        raise RuntimeConfigError("MINU_BRIDGE_MODE must explicitly be test or production")
    key=e.get("MINU_BRIDGE_BEARER_KEY","")
    if len(key)<32 or len(set(key))<12 or any(c.isspace() for c in key):
        raise RuntimeConfigError("A unique server-side bridge bearer key is required (32+ chars)")
    root=safe_absolute(e.get("MINU_BRIDGE_RUNTIME_ROOT"),"MINU_BRIDGE_RUNTIME_ROOT")
    plugin=safe_absolute(e.get("MINU_BRIDGE_PLUGIN_ROOT"),"MINU_BRIDGE_PLUGIN_ROOT")
    if root==plugin or root.is_relative_to(plugin) or plugin.is_relative_to(root) or root==Path.home() or root==Path("/"):
        raise RuntimeConfigError("Runtime and plugin source must be separate dedicated directories")
    if stat.S_IMODE(root.stat().st_mode)&0o077:
        raise RuntimeConfigError("Runtime directory must be private (0700)")
    if not regular_file(plugin/"youtube_plugin"/"jobs.py") or not regular_file(plugin/"youtube_plugin"/"config.py"):
        raise RuntimeConfigError("Plugin source package missing")
    manifest=safe_absolute(e.get("MINU_BRIDGE_MANIFEST_FILE"),"MINU_BRIDGE_MANIFEST_FILE",False)
    if not manifest.is_relative_to(root):raise RuntimeConfigError("Manifest must be inside dedicated runtime")
    load_manifest(manifest)
    try:port=int(e.get("MINU_BRIDGE_PORT","8792"))
    except ValueError:raise RuntimeConfigError("Invalid bridge port")
    if not 1024<=port<=65535:raise RuntimeConfigError("Invalid bridge port")
    ffmpeg=shutil.which(e.get("MINU_BRIDGE_FFMPEG","ffmpeg"))
    ffprobe=shutil.which(e.get("MINU_BRIDGE_FFPROBE","ffprobe"))
    if not ffmpeg or not ffprobe:raise RuntimeConfigError("FFmpeg and ffprobe must be installed")
    dirs=[root/"media",root/"out",root/"data"]
    for p in dirs:
        if p.exists():
            if not p.is_dir() or p.is_symlink() or p.resolve()!=p:raise RuntimeConfigError("Unsafe runtime subdirectory")
            if stat.S_IMODE(p.stat().st_mode)&0o077:raise RuntimeConfigError("Runtime subdirectories must be private")
        else:p.mkdir(mode=0o700)
    empty=root/"empty.env"
    if empty.exists():
        if not regular_file(empty) or empty.stat().st_size!=0:raise RuntimeConfigError("Render-only environment must be empty")
        if stat.S_IMODE(empty.stat().st_mode)&0o077:raise RuntimeConfigError("Empty environment must be private")
    else:
        fd=os.open(empty,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
    return Runtime(mode,root,plugin,manifest,*dirs,empty,key,port,ffmpeg,ffprobe)

def configure_render_environment(cfg: Runtime):
    # The bridge is render-only. Do not load the live plugin .env, OAuth, or third-party API credentials.
    for name in ("GOOGLE_CLIENT_SECRETS_FILE","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","TOKEN_ENCRYPTION_KEY","OPENAI_API_KEY","ELEVENLABS_API_KEY","PEXELS_API_KEY","PIXABAY_API_KEY","LLM_API_KEY","PLUGIN_API_KEY"):
        os.environ.pop(name,None)
    os.environ.update({"YTP_ENV_FILE":str(cfg.empty_env),"DATA_DIR":str(cfg.data),"MEDIA_ROOTS":f"{cfg.media}:{cfg.output}","FFMPEG_BINARY":cfg.ffmpeg,"FFPROBE_BINARY":cfg.ffprobe})
