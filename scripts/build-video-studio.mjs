import { cpSync, existsSync, mkdirSync, rmSync, renameSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const editorRoot = path.join(root, 'vendor', 'braincut');
const editorDependencies = path.join(editorRoot, 'node_modules', '@sveltejs', 'kit', 'package.json');
const editorBuild = path.join(editorRoot, 'build');
const editorKit = path.join(editorRoot, '.svelte-kit');
const publishedEditor = path.join(root, 'public', 'video-studio');

// Dev/QA-only route — a fictional-seed harness that must never reach a production bundle.
const previewRoute = path.join(editorRoot, 'src', 'routes', 'bridge-preview');
const previewStash = path.join(editorRoot, '.bridge-preview.stash');
// Strings that must be absent from a production build (QA hook, preview route, demo owner).
const FORBIDDEN = ['__minuTest', 'bridge-preview', 'owner-example-demo'];

function runNpm(args, extraEnv) {
  const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: root, stdio: 'inherit', shell: process.platform === 'win32', env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ${args.join(' ')} failed with status ${result.status}.`);
}

function scanForbidden(dir) {
  const hits = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(js|mjs|cjs|html|css|json|map)$/.test(name)) continue;
      const text = readFileSync(p, 'utf8');
      for (const needle of FORBIDDEN) if (text.includes(needle)) hits.push(`${needle} → ${path.relative(root, p)}`);
    }
  };
  walk(dir);
  return hits;
}

if (!existsSync(editorDependencies)) runNpm(['ci', '--prefix', path.join('vendor', 'braincut')]);

// 1) Guarantee a clean build: no stale hashed chunks or prior QA artifacts can survive.
rmSync(editorBuild, { recursive: true, force: true });
rmSync(editorKit, { recursive: true, force: true });

// 2) Exclude the dev/QA bridge-preview route from the production compile. The source is
//    restored afterwards, so a dev/QA build (VITE_MINU_QA_HOOK=1) still has the harness.
const hadPreview = existsSync(previewRoute);
if (hadPreview) renameSync(previewRoute, previewStash);
try {
  // 3) Never carry a QA hook flag into a production build, whatever the ambient env holds.
  runNpm(['run', 'build', '--prefix', path.join('vendor', 'braincut')], { VITE_MINU_QA_HOOK: '' });
} finally {
  if (hadPreview && existsSync(previewStash)) renameSync(previewStash, previewRoute);
}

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

// 4) Fail the build if any QA hook / preview surface leaked into the compiled output.
const buildLeaks = scanForbidden(editorBuild);
if (buildLeaks.length) {
  throw new Error(`Production build contains forbidden QA/preview artifacts:\n  ${buildLeaks.join('\n  ')}`);
}

mkdirSync(path.dirname(publishedEditor), { recursive: true });
// Remove stale hashed chunks before copying the current build.
rmSync(publishedEditor, { recursive: true, force: true });
cpSync(editorBuild, publishedEditor, { recursive: true });
// The nested editor is a static SPA with absolute /video-studio/ assets. Give the
// authenticated unified route its own entry so static hosting need not rewrite to root.
mkdirSync(path.join(publishedEditor, 'unified'), { recursive: true });
cpSync(path.join(editorBuild, 'index.html'), path.join(publishedEditor, 'unified', 'index.html'));

// 5) Re-assert on the published copy (defence in depth).
const publishedLeaks = scanForbidden(publishedEditor);
if (publishedLeaks.length) {
  throw new Error(`Published editor contains forbidden QA/preview artifacts:\n  ${publishedLeaks.join('\n  ')}`);
}

console.log('Synced vendor/braincut/build into public/video-studio (clean; no QA hook, no bridge-preview).');
