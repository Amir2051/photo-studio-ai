import { cpSync, existsSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const editorRoot = path.join(root, 'vendor', 'braincut');
const editorDependencies = path.join(editorRoot, 'node_modules', '@sveltejs', 'kit', 'package.json');
const editorBuild = path.join(editorRoot, 'build');
const publishedEditor = path.join(root, 'public', 'video-studio');

function runNpm(args) {
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ${args.join(' ')} failed with status ${result.status}.`);
}

if (!existsSync(editorDependencies)) runNpm(['ci', '--prefix', path.join('vendor', 'braincut')]);
runNpm(['run', 'build', '--prefix', path.join('vendor', 'braincut')]);

const resolvedRoot = path.resolve(root);
const resolvedBuild = path.resolve(editorBuild);
const resolvedPublish = path.resolve(publishedEditor);
if (resolvedBuild !== path.join(resolvedRoot, 'vendor', 'braincut', 'build')) {
  throw new Error('Refusing to copy the editor build from outside vendor/braincut/build.');
}
if (resolvedPublish !== path.join(resolvedRoot, 'public', 'video-studio')) {
  throw new Error('Refusing to replace an unexpected published editor directory.');
}
if (!existsSync(path.join(editorBuild, 'index.html'))) {
  throw new Error('The nested editor build did not produce build/index.html.');
}

mkdirSync(path.dirname(publishedEditor), { recursive: true });
// Remove stale hashed chunks before copying the current build. Keeping old chunks
// can retain obsolete code and cause the published bundle to grow on every build.
rmSync(publishedEditor, { recursive: true, force: true });
cpSync(editorBuild, publishedEditor, { recursive: true });
const signalBase = (process.env.VITE_GUEST_SIGNAL_URL || '').replace(/\/$/, '');
if (signalBase) {
  const parsed = new URL(signalBase);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid guest signaling URL');
  const guest = path.join(publishedEditor, 'guest.html');
  const escaped = signalBase.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  writeFileSync(guest, readFileSync(guest, 'utf8').replace('name="guest-signal-base" content=""', 'name="guest-signal-base" content="' + escaped + '"'));
}
console.log('Synced vendor/braincut/build into public/video-studio.');
