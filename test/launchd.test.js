'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { plist, nodePath } = require('../lib/launchd');

const opts = { node: '/bin/node', script: '/a & b/<x>/server.js', log: '/tmp/l.log', env: { PATH: '/bin', PORT: '4999', HEMMELIG: 'x' } };

test('plist escaper stier og tar bare med kjente variabler', () => {
  const x = plist(opts);
  assert.ok(x.includes('/a &amp; b/&lt;x&gt;/server.js'));
  assert.ok(x.includes('<key>PORT</key><string>4999</string>'));
  assert.ok(!x.includes('HEMMELIG') && !x.includes('AGENT_STATUS_DIR'));
});

test('plist er gyldig for macOS', { skip: process.platform !== 'darwin' }, () => {
  const j = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: plist(opts), encoding: 'utf8' }));
  assert.deepStrictEqual(j.ProgramArguments, [opts.node, opts.script]);
  assert.strictEqual(j.KeepAlive, true);
});

test('velger lenken i PATH, så brew upgrade ikke knekker autostarten', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-ld-')));
  const real = path.join(tmp, 'Cellar-node'), bin = path.join(tmp, 'bin'), other = path.join(tmp, 'other');
  fs.writeFileSync(real, ''); fs.mkdirSync(bin); fs.mkdirSync(other);
  fs.symlinkSync(real, path.join(bin, 'node'));
  fs.writeFileSync(path.join(other, 'node'), '');
  assert.strictEqual(nodePath(`${other}:${bin}`, real), path.join(bin, 'node'));
  assert.strictEqual(nodePath(other, real), real);
});
