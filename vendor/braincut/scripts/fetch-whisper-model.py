#!/usr/bin/env python3
"""Fetch the pinned Whisper Tiny ONNX assets for Minu Studio's same-origin model mirror."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

os.environ.setdefault("HF_XET_HIGH_PERFORMANCE", "1")
os.environ.setdefault("HF_HUB_ETAG_TIMEOUT", "120")
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "600")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

try:
    from huggingface_hub import snapshot_download
except ImportError as exc:
    raise SystemExit(
        "Install downloader dependencies first: "
        "python -m pip install -r scripts/requirements-whisper-model.txt"
    ) from exc

REPO = "onnx-community/whisper-tiny"
REVISION = "ff4177021cc41f7db950912b73ea4fdf7d01d8e7"
DESTINATION = Path(__file__).resolve().parents[1] / (
    "static/models/onnx-community/whisper-tiny/resolve/main"
)
EXPECTED_SHA256 = {
    "onnx/encoder_model_q4.onnx": "45a55cedf1ff46606520f5938ed40c94bd4f6b38beb2a646eed8636225342488",
    "onnx/decoder_model_merged_q4.onnx": "a7573efde84f7d018d59e50e7f860c03e26623d68e23eb6037b76135367e72eb",
}
FILES = [
    "config.json",
    "generation_config.json",
    "preprocessor_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "added_tokens.json",
    "vocab.json",
    "merges.txt",
    "onnx/encoder_model_q4.onnx",
    "onnx/decoder_model_merged_q4.onnx",
]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    DESTINATION.mkdir(parents=True, exist_ok=True)
    print(f"Fetching {REPO}@{REVISION} into {DESTINATION}", flush=True)
    snapshot_download(
        repo_id=REPO,
        revision=REVISION,
        local_dir=str(DESTINATION),
        allow_patterns=FILES,
        max_workers=8,
    )

    missing = [name for name in FILES if not (DESTINATION / name).is_file()]
    if missing:
        raise SystemExit(f"Model download incomplete; missing files: {', '.join(missing)}")

    total = 0
    print("Verified model files (SHA-256):")
    for name in FILES:
        path = DESTINATION / name
        size = path.stat().st_size
        if size == 0:
            raise SystemExit(f"Model download incomplete; empty file: {name}")
        total += size
        digest = sha256(path)
        expected = EXPECTED_SHA256.get(name)
        if expected and digest != expected:
            raise SystemExit(f"SHA-256 mismatch for {name}: expected {expected}, got {digest}")
        print(f"{size:>12}  {digest}  {name}")
    print(f"Complete: {len(FILES)} files, {total:,} bytes.")


if __name__ == "__main__":
    main()
