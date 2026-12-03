import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const buildScript = fileURLToPath(new URL('../scripts/build-static.mjs', import.meta.url));
const build = (OUT_DIR, env = {}) => spawnSync(process.execPath, [buildScript], {
  env: { ...process.env, OUT_DIR, SIM_SPEED: '2', ...env },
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

test('build rejects invalid simulation settings without replacing an existing site', (t) => {
  const out = path.join(workspace(t), 'site');
  const valid = build(out, { GPS_NOISE_M: '0' });
  assert.equal(valid.status, 0, valid.stderr);
  const configPath = path.join(out, 'config.js');
  const previous = fs.readFileSync(configPath, 'utf8');
  assert.match(previous, /"gpsNoiseM":0/);
  for (const [env, error] of [
    [{ SIM_SPEED: 'not a number' }, /SIM_SPEED must be a finite positive number/],
    [{ PING_MIN_S: '30', PING_MAX_S: '20' }, /PING_MAX_S must be at least PING_MIN_S/],
    [{ GPS_NOISE_M: '-1' }, /GPS_NOISE_M must be a finite non-negative number/],
  ]) {
    const result = build(out, env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, error);
    assert.equal(fs.readFileSync(configPath, 'utf8'), previous);
  }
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
