"""render_minu_project — turn a validated Minu Edit Project v1 doc into an mp4 with native ffmpeg.

Security model (enforced here, server-side only):
  * The caller passes an authenticated principal {tenant_id, owner_id}. It MUST equal project.owner.
  * Opaque asset_id -> file resolves ONLY through that owner's manifest (explicit per-owner
    authorization). An id absent from the owner's manifest is refused (403).
  * The resolved filename must be a bare basename; the realpath must stay inside the owner's media
    dir (path-traversal protection); and it must pass the plugin's resolve_media_path (MEDIA_ROOTS).
  * The project JSON never carries paths/URLs/keys. Originals are never modified.

The public entrypoint submit_render() uses the plugin's REAL job pipeline (youtube_plugin.jobs),
which is pointed at an isolated data dir via env so production state is untouched.
"""
from __future__ import annotations

import json
import os
import tempfile
import uuid
import subprocess
from pathlib import Path

import sys as _sys
_HERE = Path(__file__).resolve().parent
_sys.path.insert(0, str(_HERE))
from validate_project import validate_project
from title_layers import rasterize_title  # noqa: E402

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v"}
AUDIO_EXTS = {".m4a", ".aac", ".mp3", ".wav", ".ogg"}
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans.ttf",
]


class AuthzError(Exception):
    """Ownership / asset-authorization / traversal failure (maps to HTTP 403)."""


def _ffmpeg() -> str:
    return os.environ.get("FFMPEG_BINARY") or "ffmpeg"


def _font() -> str | None:
    for f in FONT_CANDIDATES:
        if Path(f).exists():
            return f
    return None


def resolve_asset(principal: dict, asset_id: str, manifest: dict, media_root: str) -> Path:
    """Owner-scoped, traversal-safe resolution of an opaque asset_id to a real file."""
    import re
    t, o = principal["tenant_id"], principal["owner_id"]
    if not all(type(v) is str and re.fullmatch(r"[A-Za-z0-9_-]{1,64}",v) for v in (t,o,asset_id)):
        raise AuthzError("Invalid owner or asset ID")
    owner_map = manifest.get(t, {}).get(o, {})
    if asset_id not in owner_map:
        raise AuthzError("Asset is not authorized")
    filename = owner_map[asset_id]
    if type(filename) is not str or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}",filename) or ".." in filename:
        raise AuthzError("Unsafe asset name")
    base=Path(media_root).resolve()
    owner_dir=base/t/o
    path=owner_dir/filename
    if owner_dir.resolve()!=owner_dir or path.resolve()!=path:
        raise AuthzError("Asset symlink rejected")
    if not path.is_file():
        raise AuthzError(f"asset {asset_id!r} file is missing")
    # Defense in depth: the plugin's own MEDIA_ROOTS gate (403 if outside approved folders).
    try:
        from youtube_plugin.config import resolve_media_path
        exts = VIDEO_EXTS | AUDIO_EXTS | {".jpg", ".jpeg", ".png"}
        resolve_media_path(str(path), exts)
    except Exception as exc:  # noqa: BLE001
        raise AuthzError(f"asset {asset_id!r}: {exc}")
    return path


def _esc_drawtext(s: str) -> str:
    return s.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'").replace("%", "\\%")


def build_command(doc: dict, resolved: dict, out_path: Path, title_files: dict | None = None) -> list[str]:
    """Build a native-ffmpeg filter_complex command for the timeline. Supported, honest subset:
    media video/overlay clips composited by z-index at their start times with trim, opacity and
    fade/crossfade (alpha fades); text overlays via drawtext; audio clips mixed with gain."""
    cv = doc["canvas"]; ex = doc["export"]
    W, H, FPS = ex["width"], ex["height"], ex["fps"]
    dur = doc["timeline"]["duration_s"]
    inputs: list[str] = ["-f", "lavfi", "-i", f"color=c=black:s={W}x{H}:r={FPS}:d={dur}"]
    vparts, aparts = [], []
    idx = 1  # input 0 is the base canvas

    # collect clips with their track kind
    vclips, aclips, tclips = [], [], []
    for tr in doc["timeline"]["tracks"]:
        for c in tr["clips"]:
            if c["type"] == "text":
                tclips.append(c)
            elif tr["kind"] == "audio":
                aclips.append(c)
            else:
                vclips.append((tr["kind"], c))
    vclips.sort(key=lambda kc: (kc[1].get("z_index", 0), kc[1]["start_s"]))

    last_v = "0:v"
    for _, c in vclips:
        start, end = c["start_s"], c["end_s"]
        span = round(end - start, 3)
        ti = c.get("trim_in_s", 0)
        src = resolved[c["asset_id"]]
        inputs += ["-ss", str(ti), "-t", str(span), "-i", str(src)]
        label = f"v{idx}"
        chain = (f"[{idx}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,"
                 f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,fps={FPS},format=yuva420p,"
                 f"setpts=PTS-STARTPTS+{start}/TB")
        op = c.get("opacity", 1)
        if op != 1:
            chain += f",colorchannelmixer=aa={op}"
        for side, st, ev in (("transition_in", start, False), ("transition_out", end, True)):
            tr = c.get(side)
            if tr and tr["kind"] in ("fade", "crossfade"):
                d = tr["duration_s"]
                if ev:
                    chain += f",fade=t=out:st={round(end - d, 3)}:d={d}:alpha=1"
                else:
                    chain += f",fade=t=in:st={start}:d={d}:alpha=1"
        chain += f"[{label}]"
        vparts.append(chain)
        outl = f"c{idx}"
        vparts.append(f"[{last_v}][{label}]overlay=0:0:enable='gte(t,{start})*lt(t,{end})':eof_action=pass[{outl}]")
        last_v = outl
        idx += 1

    # Title PNG layers use the same normalized position and packaged fonts as the editor.
    # Only pre-rasterized text enters FFmpeg; no user text is embedded in filter syntax.
    for c in sorted(tclips,key=lambda t:(t.get("z_index",0),t["start_s"])):
        if not title_files or c["clip_id"] not in title_files:raise ValueError("Missing title layer")
        inputs += ["-loop","1","-framerate",str(FPS),"-i",str(title_files[c["clip_id"]])]
        label=f"t{idx}"
        chain=f"[{idx}:v]format=rgba"
        op=c.get("opacity",1)
        if op!=1:chain+=f",colorchannelmixer=aa={op}"
        for edge in ("transition_in","transition_out"):
            tr=c.get(edge)
            if tr and tr["kind"] in ("fade","crossfade"):
                st=c["start_s"] if edge=="transition_in" else round(c["end_s"]-tr["duration_s"],3)
                typ="in" if edge=="transition_in" else "out"
                chain+=f",fade=t={typ}:st={st}:d={tr['duration_s']}:alpha=1"
        vparts.append(chain+f"[{label}]")
        outl=f"tc{idx}"
        vparts.append(f"[{last_v}][{label}]overlay=0:0:enable='gte(t,{c['start_s']})*lt(t,{c['end_s']})':eof_action=pass[{outl}]")
        last_v=outl
        idx+=1
    vlabel=f"[{last_v}]"

    # audio
    amixed = "[aout]"
    if aclips:
        amixed_srcs = []
        for c in aclips:
            start = c["start_s"]; span = round(c["end_s"] - start, 3); ti = c.get("trim_in_s", 0)
            src = resolved[c["asset_id"]]
            inputs += ["-ss", str(ti), "-t", str(span), "-i", str(src)]
            vol = round(10 ** (c.get("gain_db", 0) / 20), 4)
            lab = f"a{idx}"; delay = int(start * 1000)
            aparts.append(f"[{idx}:a]aresample=48000,adelay={delay}|{delay},volume={vol}[{lab}]")
            amixed_srcs.append(f"[{lab}]")
            idx += 1
        aparts.append(f"{''.join(amixed_srcs)}amix=inputs={len(amixed_srcs)}:normalize=0,"
                      f"apad,atrim=0:{dur}[aout]")
    else:
        # audio-less project (e.g. an AI Director cut with no audio bed): add a silent track so the
        # mp4 still has an aac stream. The silent input's index is the count of -i flags already
        # present (robust to how idx was tracked above), not the stale `idx`.
        sil_index = inputs.count("-i")
        inputs += ["-f", "lavfi", "-t", str(dur), "-i", "anullsrc=r=48000:cl=stereo"]
        # route the silent input through the filtergraph to the [aout] pad, so `-map [aout]` works
        # (a bare input stream must be mapped as `N:a` without brackets; keeping one labelled pad
        # for both branches avoids that pitfall)
        aparts.append(f"[{sil_index}:a]anull[aout]")

    fc = ";".join(vparts + aparts)
    cmd = [_ffmpeg(), "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *inputs,
           "-filter_complex", fc, "-map", vlabel, "-map", amixed,
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(FPS),
           "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", str(dur),
           "-movflags", "+faststart", str(out_path)]
    return cmd


def ffprobe(path: Path) -> dict:
    exe = os.environ.get("FFPROBE_BINARY") or "ffprobe"
    out = subprocess.run([exe, "-v", "error", "-show_entries",
                          "format=duration:stream=codec_type,width,height,codec_name",
                          "-of", "json", str(path)], capture_output=True, text=True, timeout=60)
    return json.loads(out.stdout or "{}")


def render_work(doc: dict, principal: dict, manifest: dict, media_root: str, out_dir: str, progress) -> dict:
    """work(progress) body: validate, authorize, resolve, render, probe. Returns a result dict."""
    progress("validating")
    ok, errs = validate_project(doc)
    if not ok:
        from youtube_plugin.errors import PluginError
        raise PluginError("Project failed validation: " + "; ".join(errs[:6]), 422)
    if doc["owner"] != principal:
        raise AuthzError("project.owner does not match the authenticated principal")

    progress("authorizing assets")
    resolved = {}
    for tr in doc["timeline"]["tracks"]:
        for c in tr["clips"]:
            if c["type"] == "media":
                resolved[c["asset_id"]] = resolve_asset(principal, c["asset_id"], manifest, media_root)

    progress("rendering")
    # Output is written under the owner's own subtree so media is never addressable across owners.
    # Unique result per render avoids overwriting a previous successful job.
    media_name=f"{doc['project_id']}-{uuid.uuid4().hex[:12]}.mp4"
    base=Path(out_dir).resolve()
    owner_dir=base/principal["tenant_id"]/principal["owner_id"]
    if owner_dir.resolve()!=owner_dir:raise AuthzError("Invalid owner output directory")
    owner_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
    out_path=owner_dir/media_name
    partial=owner_dir/(media_name+".partial.mp4")
    try:
        with tempfile.TemporaryDirectory(prefix="title-layers-",dir=owner_dir) as tmp:
            layers={}
            for track in doc["timeline"]["tracks"]:
                for clip in track["clips"]:
                    if clip["type"]=="text":
                        target=Path(tmp)/(clip["clip_id"]+".png")
                        rasterize_title(clip["text"],doc["canvas"],doc["export"],target)
                        layers[clip["clip_id"]]=target
            cmd=build_command(doc,resolved,partial,layers)
            res=subprocess.run(cmd,capture_output=True,text=True,timeout=3600)
            if res.returncode!=0:
                from youtube_plugin.errors import PluginError
                raise PluginError("Native FFmpeg render failed",500)
            if not partial.is_file() or not partial.stat().st_size:raise RuntimeError("Missing render output")
            info=ffprobe(partial)
            if not info.get("streams"):raise RuntimeError("Render output probe failed")
            partial.replace(out_path)
    finally:
        if partial.exists():partial.unlink()

    progress("probing")
    info = ffprobe(out_path)
    fmt = info.get("format", {})
    vstream = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), {})
    astream = next((s for s in info.get("streams", []) if s.get("codec_type") == "audio"), {})
    return {
        "media_name": media_name,
        "owner": principal,
        "duration_s": round(float(fmt.get("duration", 0)), 3),
        "width": vstream.get("width"), "height": vstream.get("height"),
        "video_codec": vstream.get("codec_name"), "audio_codec": astream.get("codec_name"),
        "project_id": doc["project_id"],
    }


def submit_render(doc: dict, principal: dict, manifest: dict, media_root: str, out_dir: str) -> dict:
    """Submit through the plugin's REAL async job pipeline. Returns {job_id, status, next}."""
    from youtube_plugin import jobs
    return jobs.submit("render_minu_project",
                       lambda progress: render_work(doc, principal, manifest, media_root, out_dir, progress))
