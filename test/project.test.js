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

test('hooken finner forelderen når appen lagrer koblingen etter oppstart', () => {
  const { spawnSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-sen-'));
  const apps = path.join(root, 'apps'), org = path.join(apps, 'acc', 'org'), dir = path.join(root, 'status');
  fs.mkdirSync(org, { recursive: true });
  const transcript = path.join(root, 't.jsonl');
  fs.writeFileSync(transcript, '');
  const env = { ...process.env, HOME: root, AGENT_STATUS_DIR: dir, AGENT_BOARD_APP_SESSIONS: apps };
  delete env.AGENT_BOARD_URL;
  const hook = (hook_event_name, more) => {
    spawnSync('node', [path.join(__dirname, '..', 'hooks', 'agent-board-hook.js')], { env, input: JSON.stringify({ session_id: 'cli-barn', cwd: root, transcript_path: transcript, hook_event_name, ...more }) });
    return JSON.parse(fs.readFileSync(path.join(dir, 'cli-barn.jsonl'), 'utf8').trim().split('\n').pop());
  };
  assert.strictEqual(hook('SessionStart').parent, undefined);
  fs.writeFileSync(path.join(org, 'local_p.json'), JSON.stringify({ cliSessionId: 'cli-forelder' }));
  fs.writeFileSync(path.join(org, 'local_b.json'), JSON.stringify({ cliSessionId: 'cli-barn', spawnedFrom: { sessionId: 'local_p' } }));
  assert.strictEqual(hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }).parent, 'cli-forelder');
  assert.strictEqual(hook('Stop').parent, 'cli-forelder');
});
