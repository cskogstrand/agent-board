'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { newer, create } = require('../lib/update');

test('versjoner sammenlignes som tall', () => {
  assert.ok(newer('0.10.0', '0.9.9'));
  assert.ok(newer('1.0.0', '0.99.0'));
  assert.ok(!newer('0.2.0', '0.2.0'));
  assert.ok(!newer('0.1.9', '0.2.0'));
});

test('finner ny versjon på origin, oppdaterer, og nekter med lokale endringer', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-upd-'));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
  const pkg = (dir, v) => fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: v }));

  const origin = path.join(tmp, 'origin.git'), dev = path.join(tmp, 'dev'), inst = path.join(tmp, 'inst');
  g(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  g(tmp, 'clone', '-q', origin, dev);
  g(dev, 'checkout', '-q', '-b', 'main');
  pkg(dev, '0.1.0'); g(dev, 'add', '.'); g(dev, 'commit', '-qm', 'v1'); g(dev, 'push', '-q', 'origin', 'main');
  g(tmp, 'clone', '-q', origin, inst);

  const u = create(inst, '0.1.0');
  await u.check();
  assert.strictEqual(u.state().available, false);

  pkg(dev, '0.2.0'); g(dev, 'commit', '-qam', 'v2'); g(dev, 'push', '-q', 'origin', 'main');
  await u.check();
  assert.deepStrictEqual([u.state().latest, u.state().available, u.state().error], ['0.2.0', true, null]);

  fs.writeFileSync(path.join(inst, 'package.json'), '{"version":"0.1.0","x":1}');
  await assert.rejects(u.update(), /lokale endringer/);
  g(inst, 'checkout', '-q', 'package.json');

  assert.strictEqual(await u.update(), '0.2.0');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(inst, 'package.json'))).version, '0.2.0');

  const nogit = create(tmp + '/ingen', '0.1.0');
  assert.strictEqual(nogit.state().canUpdate, false);
});
