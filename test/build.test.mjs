import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const buildScript = fileURLToPath(new URL('../scripts/build-static.mjs', import.meta.url));
const build = OUT_DIR => spawnSync(process.execPath, [buildScript], {
  env: { ...process.env, OUT_DIR, SIM_SPEED: '2' },
  encoding: 'utf8',
});
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nztt-build-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('build creates static output and can rebuild its own output', (t) => {
  const out = path.join(workspace(t), 'site');
  const first = build(out);
  assert.equal(first.status, 0, first.stderr);
  assert.match(fs.readFileSync(path.join(out, 'config.js'), 'utf8'), /mode: 'local'[\s\S]*"simSpeed":2/);
  assert.ok(fs.existsSync(path.join(out, 'routes.geojson')));
  const second = build(out);
  assert.equal(second.status, 0, second.stderr);
});

test('build refuses unmarked non-empty outputs without deleting files', (t) => {
  const out = workspace(t);
  const keep = path.join(out, 'keep.txt');
  fs.writeFileSync(keep, 'keep');
  const result = build(out);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to replace unmarked output directory/);
  assert.equal(fs.readFileSync(keep, 'utf8'), 'keep');
});

test('build refuses source paths and aliases to them', (t) => {
  const dir = workspace(t);
  const alias = path.join(dir, 'source');
  fs.symlinkSync(fileURLToPath(new URL('../public', import.meta.url)), alias, 'junction');
  for (const out of ['public', alias, path.join(alias, 'nested'), '.']) {
    const result = build(out);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refusing to use.*as output dir/);
  }
});
