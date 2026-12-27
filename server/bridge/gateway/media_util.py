"""Owner-scoped media path resolution + HTTP byte-range parsing for the isolated endpoint.
Factored out so traversal safety and range math are unit-testable without the HTTP server."""
import re
from pathlib import Path

NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")


def safe_media_path(out_root, tenant_id, owner_id, name):
    """Resolve OUT/<tenant>/<owner>/<name>, or None if the name is unsafe or escapes the
    owner's directory. Rejects traversal (.., slashes) and anything off the owner subtree."""
    if not name or not NAME_RE.match(name) or "/" in name or "\\" in name or ".." in name:
        return None
    if not tenant_id or not owner_id:
        return None
    base = Path(out_root).resolve()
    owner_dir = (base / tenant_id / owner_id).resolve()
    # owner dir must stay under base (defense in depth against odd tenant/owner values)
    if base not in owner_dir.parents and owner_dir != base:
        return None
    target = (owner_dir / name).resolve()
    if owner_dir not in target.parents:
        return None
    return target


def parse_range(header, size):
    """Parse a single HTTP Range. Returns ('full', None) | ('ok', (start,end)) | ('unsat', None)."""
    if not header:
        return ("full", None)
    m = re.match(r"bytes=(\d*)-(\d*)$", header.strip())
    if not m or (m.group(1) == "" and m.group(2) == ""):
        return ("unsat", None)
    if m.group(1) == "":  # suffix: last N bytes
        n = int(m.group(2))
        if n <= 0:
            return ("unsat", None)
        length = min(n, size)
        return ("ok", (size - length, size - 1))
    start = int(m.group(1))
    end = int(m.group(2)) if m.group(2) else size - 1
    if start >= size or start > end:
        return ("unsat", None)
    return ("ok", (start, min(end, size - 1)))
