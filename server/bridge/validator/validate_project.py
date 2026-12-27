"""Validate a Minu Edit Project v1 document: JSON Schema (Draft 2020-12) + semantic checks
the schema cannot express. Pure, import-safe, no I/O beyond loading the schema file.

The YouTube-plugin render tool imports validate_project() and refuses to render anything that
does not pass. Asset IDs are opaque; this module never resolves them to paths — resolution and
ownership/scope enforcement happen server-side in the render tool.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from jsonschema import Draft202012Validator

SCHEMA_PATH = Path(__file__).resolve().parent.parent / "schema" / "minu-edit-project-v1.schema.json"
SCHEMA = json.loads(SCHEMA_PATH.read_text())
_VALIDATOR = Draft202012Validator(SCHEMA)

SCHEMA_VERSION = "minu-edit-project-v1"
# Supported, honestly advertised capabilities. Anything outside these is rejected, not faked.
SUPPORTED_VIDEO_CODECS = {"h264"}
SUPPORTED_AUDIO_CODECS = {"aac"}
SUPPORTED_CONTAINERS = {"mp4"}
SUPPORTED_TRANSITIONS = {"none", "fade", "crossfade"}
MAX_DURATION_S = 14400          # 4h hard ceiling (DoS / runaway guard)
MAX_VIDEO_TRACKS = 16
MAX_AUDIO_TRACKS = 16
MAX_OVERLAY_TRACKS = 32
MAX_CLIPS_TOTAL = 4000
TIME_TOLERANCE_S = 0.05         # float slack for trim/timeline span equality
# An opaque asset id must be exactly this; anything with a slash, dot-dot, scheme or space is refused.
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_TRAVERSAL = ("..", "/", "\\", "://", ":")


def _looks_like_path_or_url(s: str) -> bool:
    return any(tok in s for tok in _TRAVERSAL)


def validate_project(doc) -> tuple[bool, list[str]]:
    """Return (ok, errors). ok is True only when the document is a fully supported, bounded,
    internally consistent project. Never raises on bad input."""
    errors: list[str] = []
    if not isinstance(doc, dict):
        return False, ["top-level value must be a JSON object"]

    # 1. Structural: JSON Schema (also enforces additionalProperties:false everywhere).
    for e in sorted(_VALIDATOR.iter_errors(doc), key=lambda e: list(e.path))[:50]:
        loc = "/".join(str(p) for p in e.path) or "<root>"
        errors.append(f"schema: {loc}: {e.message[:200]}")
    if errors:
        return False, errors  # semantic checks assume the structure holds

    # 2. Opaque-id hygiene (defence in depth beyond the pattern): no path/URL anywhere an id is used.
    for a in doc["assets"]:
        if _looks_like_path_or_url(a["asset_id"]):
            errors.append(f"assets: asset_id {a['asset_id']!r} looks like a path or URL; ids must be opaque")
    owner = doc["owner"]
    for k in ("tenant_id", "owner_id"):
        if _looks_like_path_or_url(owner[k]):
            errors.append(f"owner.{k} must be an opaque id, not a path/URL")

    # 3. Unique ids.
    asset_ids = [a["asset_id"] for a in doc["assets"]]
    if len(asset_ids) != len(set(asset_ids)):
        errors.append("assets: duplicate asset_id")
    assets = {a["asset_id"]: a for a in doc["assets"]}
    track_ids, clip_ids = [], []
    tracks = doc["timeline"]["tracks"]

    # 4. Per-kind track caps.
    kinds = [t["kind"] for t in tracks]
    if kinds.count("video") > MAX_VIDEO_TRACKS:
        errors.append(f"too many video tracks (>{MAX_VIDEO_TRACKS})")
    if kinds.count("audio") > MAX_AUDIO_TRACKS:
        errors.append(f"too many audio tracks (>{MAX_AUDIO_TRACKS})")
    if kinds.count("overlay") > MAX_OVERLAY_TRACKS:
        errors.append(f"too many overlay tracks (>{MAX_OVERLAY_TRACKS})")

    tl_dur = doc["timeline"]["duration_s"]
    total_clips = 0
    for t in tracks:
        track_ids.append(t["track_id"])
        tkind = t["kind"]
        for c in t["clips"]:
            total_clips += 1
            clip_ids.append(c["clip_id"])
            where = f"track {t['track_id']}/clip {c['clip_id']}"
            # time ordering
            if not c["end_s"] > c["start_s"]:
                errors.append(f"{where}: end_s must be greater than start_s")
            if c["end_s"] > tl_dur + TIME_TOLERANCE_S:
                errors.append(f"{where}: end_s {c['end_s']} exceeds timeline duration_s {tl_dur}")
            has_in, has_out = "trim_in_s" in c, "trim_out_s" in c
            if has_in != has_out:
                errors.append(f"{where}: trim_in_s and trim_out_s must be given together")
            if has_in and has_out and not c["trim_out_s"] > c["trim_in_s"]:
                errors.append(f"{where}: trim_out_s must be greater than trim_in_s")
            # type-specific
            if c["type"] == "media":
                aid = c.get("asset_id")
                if aid not in assets:
                    errors.append(f"{where}: asset_id {aid!r} is not declared in assets[]")
                else:
                    a = assets[aid]
                    # track/asset kind compatibility
                    if tkind in ("video", "overlay") and a["kind"] == "audio":
                        errors.append(f"{where}: audio asset on a {tkind} track")
                    if tkind == "audio" and a["kind"] != "audio":
                        errors.append(f"{where}: non-audio asset on an audio track")
                    # trim within known asset duration
                    if has_out and "duration_s" in a and c["trim_out_s"] > a["duration_s"] + TIME_TOLERANCE_S:
                        errors.append(f"{where}: trim_out_s {c['trim_out_s']} exceeds asset duration {a['duration_s']}")
                    # no implicit speed change: trimmed span must match timeline span (no speed field exists)
                    if has_in and has_out:
                        trim_span = c["trim_out_s"] - c["trim_in_s"]
                        tl_span = c["end_s"] - c["start_s"]
                        if abs(trim_span - tl_span) > TIME_TOLERANCE_S:
                            errors.append(f"{where}: trimmed span {trim_span:.3f}s != timeline span {tl_span:.3f}s "
                                          "(speed changes are not a supported effect)")
            elif c["type"] == "text":
                if tkind == "audio":
                    errors.append(f"{where}: text clip on an audio track")
                tx=c["text"]
                if tx.get("x",0.1)+tx.get("box_width",0.8)>1.000001:
                    errors.append(f"{where}: normalized title box exceeds canvas width")
                if any(ord(ch)<32 and ch not in "\t\n\r" for ch in tx["content"]):
                    errors.append(f"{where}: title contains unsupported control characters")
            # transitions: honest capability gate (schema enum already restricts; double-check)
            for side in ("transition_in", "transition_out"):
                tr = c.get(side)
                if tr and tr["kind"] not in SUPPORTED_TRANSITIONS:
                    errors.append(f"{where}: unsupported {side} {tr['kind']!r}")

    if len(track_ids) != len(set(track_ids)):
        errors.append("timeline: duplicate track_id")
    if len(clip_ids) != len(set(clip_ids)):
        errors.append("timeline: duplicate clip_id across the project")
    if total_clips > MAX_CLIPS_TOTAL:
        errors.append(f"too many clips total ({total_clips} > {MAX_CLIPS_TOTAL})")

    # 5. Export capability gate (honest: reject unsupported, never silently downgrade).
    ex = doc["export"]
    if ex["video_codec"] not in SUPPORTED_VIDEO_CODECS:
        errors.append(f"export.video_codec {ex['video_codec']!r} is not supported")
    if ex["audio_codec"] not in SUPPORTED_AUDIO_CODECS:
        errors.append(f"export.audio_codec {ex['audio_codec']!r} is not supported")
    if ex["container"] not in SUPPORTED_CONTAINERS:
        errors.append(f"export.container {ex['container']!r} is not supported")

    return (not errors), errors


def canonicalize(doc: dict) -> str:
    """Stable serialization for round-trip equality and content hashing."""
    return json.dumps(doc, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def load_and_validate(path: str) -> tuple[bool, list[str], dict | None]:
    try:
        doc = json.loads(Path(path).read_text())
    except (OSError, json.JSONDecodeError) as exc:
        return False, [f"could not read/parse JSON: {exc}"], None
    ok, errs = validate_project(doc)
    return ok, errs, (doc if ok else None)


if __name__ == "__main__":
    import sys
    ok, errs, _ = load_and_validate(sys.argv[1])
    print("VALID" if ok else "INVALID")
    for e in errs:
        print("  -", e)
    sys.exit(0 if ok else 1)
