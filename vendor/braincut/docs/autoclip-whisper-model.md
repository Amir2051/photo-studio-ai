# AutoClip local Whisper model delivery

AutoClip uses BrowserWhisper with the multilingual Whisper Tiny ONNX model, q4 precision. Model weights are downloaded separately from video/audio processing, served from the Minu Studio origin, and cached by BrowserWhisper in browser OPFS storage.

## Pinned model

- Repository: `onnx-community/whisper-tiny`
- Revision: `ff4177021cc41f7db950912b73ea4fdf7d01d8e7`
- BrowserWhisper: `2.0.0`
- Precision: `q4`
- Model URL base: `/models/onnx-community/whisper-tiny/resolve/main/`

The model preparation script downloads only the tokenizer/config files and the q4 encoder/decoder files needed by this runtime. The two large ONNX files are SHA-256 checked against the pinned repository revision.

## Prepare model assets

Install the downloader dependencies in a Python environment:

```bash
python3 -m pip install -r scripts/requirements-whisper-model.txt
npm run models:prepare
```

The assets are written under `static/models/onnx-community/whisper-tiny/`. That path is intentionally ignored by Git; do not commit the binary weights or add them to the application bundle's source history.

For a constrained development connection, fetch the same pinned files on a machine with a reliable connection and copy the directory into the ignored `static/models` path. The downloader is resumable through Hugging Face Hub's local cache. Keep the revision pinned and verify the hashes before use.

## Browser behavior

The postinstall patch redirects Transformers.js model requests to the current app origin. This avoids a direct first-run download from Hugging Face and allows the app's normal static asset/CDN delivery path to serve the model.

In AutoClip, the user explicitly selects **Prepare local Whisper model**. Progress is shown before transcription begins. Once loaded, BrowserWhisper caches the model in the browser; later sessions can reuse that cache, including when offline. Video/audio remain in the browser and are not uploaded for transcription.

## Development preview

`vite.autoclip-test.config.ts` is a local-only test configuration that adds COOP/COEP headers for browser isolation. By default it serves files from `static/models`.

An optional relay can be used for controlled development tests:

```bash
AUTCLIP_MODEL_PROXY=http://127.0.0.1:8765 npm run dev -- --host 127.0.0.1 --port 4178 --config vite.autoclip-test.config.ts
```

The relay is optional and must be started intentionally. It is not a production configuration.

## Production gate

This change does not deploy model assets or modify Nginx/Cloudflare headers. A production release still needs:
1. the verified model files included in the release's `/models/...` static path (or a same-origin CDN path);
2. a compatibility review of COOP/COEP headers across authentication, embeds, and third-party resources;
3. confirmation of the ONNX conversion repository's redistribution terms. The upstream Whisper Tiny model is identified by the ONNX Community card, but that card does not declare an explicit license field; do not publish the converted weights until this is confirmed.
