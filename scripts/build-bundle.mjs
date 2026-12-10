// Builds dist/calmercard.bundle.js: the extension's CSS + JS in one file, in manifest order.
// Used for testing by injecting into a live page, and handy for a bookmarklet-style install.
// The bundle also carries src/selftest.js (CalmerCard.selfTest()), which the extension doesn't,
// and its version says which commit it was built from, so a report from a test build can't be
// mistaken for one from the released extension.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const cs = manifest.content_scripts[0];
const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); } catch { return ''; } };
const sha = git('rev-parse', '--short', 'HEAD');
const dirty = git('status', '--porcelain', '--', 'src', 'manifest.json') ? '.dirty' : '';
const stamp = `${manifest.version}+dev${sha ? '.' + sha : ''}${dirty}`;

const css = cs.css.map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
const files = [...cs.js];
files.splice(files.indexOf('src/boot.js'), 0, 'src/selftest.js'); // before boot, like any module
let js = files.map((f) => `// ---- ${f} ----\n` + readFileSync(join(root, f), 'utf8')).join('\n');
const marker = `{ version: '${manifest.version}' }`;
if (!js.includes(marker)) throw new Error(`src/core.js does not say version '${manifest.version}' (manifest.json does). Make them match.`);
js = js.replace(marker, `{ version: '${stamp}' }`);
const out = `(() => {
  const s = document.createElement('style');
  s.id = 'calmercard-css';
  s.textContent = ${JSON.stringify(css)};
  (document.getElementById('calmercard-css') || {}).remove?.();
  document.head.append(s);
})();
${js}
`;
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist/calmercard.bundle.js'), out);
console.log('dist/calmercard.bundle.js', out.length, 'bytes', stamp);
