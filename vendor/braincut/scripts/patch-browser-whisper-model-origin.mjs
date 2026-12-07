import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const browserWhisperPackage = JSON.parse(
  readFileSync(resolve(root, 'node_modules/browser-whisper/package.json'), 'utf8')
);
if (browserWhisperPackage.version !== '2.0.0') {
  throw new Error(
    `Expected browser-whisper 2.0.0; found ${browserWhisperPackage.version}. Review the model-origin patch before upgrading.`
  );
}

const upstream = 'remoteHost: "https://huggingface.co/",';
const previousLocal = 'remoteHost: "https://models.safenestt.com/",';
const local = 'remoteHost: "https://models.safenestt.com/models/",';
const targets = [
  'node_modules/browser-whisper/dist/index.js',
  'node_modules/@huggingface/transformers/dist/transformers.js',
  'node_modules/@huggingface/.transformers-ZHVQYOLv/dist/transformers.js'
];

let patched = 0;
for (const relativePath of targets) {
  const path = resolve(root, relativePath);
  if (!existsSync(path)) continue;
  const source = readFileSync(path, 'utf8');
  const upstreamCount = source.split(upstream).length - 1;
  const localCount = source.split(local).length - 1;
  const previousLocalCount = source.split(previousLocal).length - 1;

  if (localCount === 1 && upstreamCount === 0 && previousLocalCount === 0) {
    console.log(`[AutoClip] Dedicated model origin already configured in ${relativePath}.`);
    continue;
  }
  if (upstreamCount === 1 && localCount === 0 && previousLocalCount === 0) {
    writeFileSync(path, source.replace(upstream, local));
    patched++;
    console.log(`[AutoClip] Configured dedicated model origin in ${relativePath}.`);
    continue;
  }
  if (previousLocalCount === 1 && upstreamCount === 0 && localCount === 0) {
    writeFileSync(path, source.replace(previousLocal, local));
    patched++;
    console.log(`[AutoClip] Corrected dedicated model path in ${relativePath}.`);
    continue;
  }
  if (upstreamCount === 0 && localCount === 0 && previousLocalCount === 0) continue;
  throw new Error(
    `Unexpected model-host configuration in ${relativePath} (upstream=${upstreamCount}, local=${localCount}, previous=${previousLocalCount}); refusing an unsafe patch.`
  );
}

if (!patched && !targets.some((relativePath) => {
  const path = resolve(root, relativePath);
  return existsSync(path) && readFileSync(path, 'utf8').includes(local);
})) {
  throw new Error('Could not find the BrowserWhisper/Transformers.js model-host setting to patch.');
}
