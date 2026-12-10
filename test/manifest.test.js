// Run with: node --test
// A release where the manifest and the code disagree can't be told apart in a feedback issue,
// and a script missing from the manifest is a feature that silently never loads.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const scripts = manifest.content_scripts[0].js;

test('manifest.json and src/core.js say the same version', () => {
  const core = fs.readFileSync(path.join(root, 'src/core.js'), 'utf8');
  const m = core.match(/version: '([^']+)'/);
  assert.ok(m, 'src/core.js has a version');
  assert.strictEqual(m[1], manifest.version);
});

test('every script in the manifest exists', () => {
  for (const f of scripts.concat(manifest.content_scripts[0].css)) assert.ok(fs.existsSync(path.join(root, f)), f);
});

test('every module in src/ is in the manifest, except the test-only self-test', () => {
  const onDisk = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f).sort();
  const listed = scripts.concat(['src/selftest.js']).sort();
  assert.deepStrictEqual(onDisk, listed);
});

test('core loads first, state before anything that asks it, boot last', () => {
  assert.strictEqual(scripts[0], 'src/core.js');
  assert.strictEqual(scripts[scripts.length - 1], 'src/boot.js');
  assert.ok(scripts.indexOf('src/state.js') < scripts.indexOf('src/data.js'));
  assert.ok(scripts.indexOf('src/calendar.js') < scripts.indexOf('src/availability.js'));
  assert.ok(scripts.indexOf('src/calendar.js') < scripts.indexOf('src/dragmove.js'));
});
