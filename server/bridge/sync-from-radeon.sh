#!/usr/bin/env bash
# Copy ONLY the allowlisted, verified bridge files from the Radeon into this versioned package
# and verify every SHA-256 against the values pinned below. Allowlist-only: runtime data
# (*.db/*.sqlite), credentials (server.key/*.env) and fixtures (studio-qa/evidence, fictional
# media) are never matched and so cannot be copied.
#
# RUN ONLY AFTER the Granite comparison on the Radeon has finished. This touches no GPU/CPU
# work — it is a single-file rsync per entry over the LAN SSH key — but do not run it while the
# user has asked to leave the Radeon alone.
set -euo pipefail

RADEON="${RADEON:-user@host.invalid}"
KEY="${KEY:-$HOME/.ssh/minu_sync_identity}"
SRC_BASE="${SRC_BASE:-/home/USER/minu-yt-bridge}"
DEST="$(cd "$(dirname "$0")" && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# src_rel | dest_rel (or "-" to verify only) | sha256 | class
ALLOW=$(cat <<'EOF'
gateway/bridge_endpoint.py|gateway/bridge_endpoint.py|8d97531614a67b416fe2dd150355b10190bd466c74634766914e3db94953a1de|prod
gateway/job_store.py|gateway/job_store.py|c1c7d59c91ee3136dd235e7347b583fcd868312f1e2eb003cf6541d28fa9e835|prod
gateway/media_util.py|gateway/media_util.py|64471dfdf1c4a51ab7800b1774e3f145e782be7a2c0bc6be0e0798dc18273d57|prod
validator/bridge_render.py|validator/bridge_render.py|be6859813c70708177aaa8c256b8c42708f4a667c7534ae03682a83ffee9c269|prod
validator/validate_project.py|validator/validate_project.py|efeb7a13b1064701047caddf0b3abd62aa91dc98e25cf57b32401ff1adf16c14|prod
schema/minu-edit-project-v1.schema.json|schema/minu-edit-project-v1.schema.json|ed32d6fde8924ea7f4584b67d8c3cef6c2c1aaaf9f83c29ef0c69711c3268a4e|prod
gateway/store_test.py|tests/store_test.py|572f7b7f3245ecad66486fa7c29edfd5522e895f17e688af512e733ae3970f45|test
studio_qa.mjs|tests/studio_qa.mjs|f4e6c0fded3b613442cf6064d2b07cdc896e97dc2b543c795dcc70151e7b6fae|test
studio-qa/minu-yt-gateway.mjs|-|d1e9e289092554ce3d94ff2ab68b5116e1d9b3741b8afa279be29af9c3d086e0|superseded
EOF
)

echo "Syncing verified bridge files from $RADEON:$SRC_BASE"
: > "$DEST/MANIFEST.sha256"
while IFS='|' read -r src dest sha cls; do
  [ -z "$src" ] && continue
  rsync -a -e "ssh -o BatchMode=yes -i $KEY" "$RADEON:$SRC_BASE/$src" "$STAGE/one" >/dev/null
  got=$(sha256sum "$STAGE/one" | awk '{print $1}')
  if [ "$got" != "$sha" ]; then
    echo "CHECKSUM MISMATCH for $src" >&2
    echo "  expected $sha" >&2
    echo "  got      $got" >&2
    exit 1
  fi
  echo "ok  $src  ($cls)"
  if [ "$dest" = "-" ]; then
    echo "    verify-only (superseded by server/minu-yt-gateway.mjs in this repo)"
  else
    mkdir -p "$DEST/$(dirname "$dest")"
    cp "$STAGE/one" "$DEST/$dest"
    ( cd "$DEST" && sha256sum "$dest" >> MANIFEST.sha256 )
  fi
  rm -f "$STAGE/one"
done <<< "$ALLOW"

echo
echo "All source checksums verified (8 bridge files + schema). Placed files (see MANIFEST.sha256):"
cat "$DEST/MANIFEST.sha256"
echo
echo "Next: review 'git status', then commit. Nothing is deployed."
