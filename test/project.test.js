'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectName, appParent } = require('../lib/common');

test('worktree hører til hovedrepoet, undermapper til repoet', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-pr-'));
  const repo = path.join(d, 'mitt-repo'), wt = path.join(d, '.worktrees', 'deps', 'kopi');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'kopi'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src'));
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${repo}/.git/worktrees/kopi\n`);
  assert.strictEqual(projectName(path.join(repo, 'src')), 'mitt-repo');
  assert.strictEqual(projectName(path.join(wt, 'src')), 'mitt-repo');
});

test('finner forelderøkta til en økt appen startet', () => {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-app-')), 'acc', 'org');
  fs.mkdirSync(d, { recursive: true });
  const w = (f, o) => fs.writeFileSync(path.join(d, f), JSON.stringify(o));
  w('local_p.json', { sessionId: 'local_p', cliSessionId: 'cli-forelder' });
  w('local_b.json', { sessionId: 'local_b', cliSessionId: 'cli-barn', spawnedFrom: { sessionId: 'local_p' } });
  w('local_x.json', { sessionId: 'local_x', cliSessionId: 'cli-alene' });
  const root = path.dirname(path.dirname(d));
  assert.strictEqual(appParent('cli-barn', root), 'cli-forelder');
  assert.strictEqual(appParent('cli-alene', root), undefined);
  assert.strictEqual(appParent('cli-barn', path.join(root, 'finnes-ikke')), undefined);
});

test('trådens rot er øverste forelder, og sykler stopper', () => {
  const { threadRoot } = require('../lib/common');
  const all = [{ id: 'r' }, { id: 'm', parent: 'r' }, { id: 'b', parent: 'm' }, { id: 'x', parent: 'y' }, { id: 'y', parent: 'x' }];
  const find = (id) => all.find((a) => a.id === id);
  assert.strictEqual(threadRoot(all[2], find).id, 'r');
  assert.strictEqual(threadRoot(all[0], find).id, 'r');
  assert.ok(['x', 'y'].includes(threadRoot(all[3], find).id));
  assert.strictEqual(threadRoot({ id: 'z', parent: 'ukjent' }, find).id, 'z');
});

test('utenfor et repo: hjemmemappa og mapper rett under den vises som ~-sti', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-home-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  try {
    fs.mkdirSync(path.join(home, 'projects', 'løs', 'src'), { recursive: true });
    assert.strictEqual(projectName(home), '~');
    assert.strictEqual(projectName(path.join(home, 'projects')), '~/projects');
    assert.strictEqual(projectName(path.join(home, 'projects', 'løs')), 'løs');
    assert.strictEqual(projectName(path.join(home, 'projects', 'løs', 'src')), 'src');
  } finally { process.env.HOME = old; }
});
