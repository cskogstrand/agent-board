'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFileSync, spawn } = require('child_process');
const { parseGitStatus, gitStatus } = require('../lib/common');

test('tolker git status --porcelain=v2 --branch', () => {
  assert.deepStrictEqual(parseGitStatus([
    '# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b server.js', '? ny.txt', '! ignorert.log', '',
  ].join('\n')), { branch: 'main', upstream: true, ahead: 2, behind: 1, dirty: 2 });
  assert.deepStrictEqual(parseGitStatus('# branch.oid abc\n# branch.head (detached)\n'), { branch: '(detached)', upstream: false, ahead: 0, behind: 0, dirty: 0 });
});

test('git-status for et ekte repo, undefined utenfor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-git-'));
  assert.strictEqual(await gitStatus(dir), undefined);
  assert.strictEqual(await gitStatus(undefined), undefined);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  assert.deepStrictEqual(await gitStatus(dir), { branch: 'main', upstream: false, ahead: 0, behind: 0, dirty: 1 });
});

test('serveren oppdaterer git-status etter en commit utenfor økta, og fjerner den når mappa er slettet', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-git-'));
  const repo = path.join(tmp, 'repo'), busy = path.join(tmp, 'andres'), gone = path.join(tmp, 'slettet'), dir = path.join(tmp, 'status');
  fs.mkdirSync(dir);
  for (const d of [repo, busy]) { fs.mkdirSync(d); execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d }); }
  fs.writeFileSync(path.join(busy, 'a.txt'), 'x');
  const old = { branch: 'main', upstream: false, ahead: 0, behind: 0, dirty: 3 };
  // s3 var ren, men på en annen branch: branchen oppdateres, den nye fila er ikke dens
  for (const [id, cwd, git] of [['s1', repo, old], ['s2', gone, old], ['s3', busy, { ...old, branch: 'x', dirty: 0 }]]) fs.writeFileSync(path.join(dir, id + '.jsonl'), JSON.stringify({ session_id: id, source: 'claude-code', status: 'done', cwd, git, ts: new Date().toISOString() }) + '\n');
  const port = await new Promise((r) => { const n = net.createServer().listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => r(p)); }); });
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, HOME: tmp, AGENT_STATUS_DIR: dir, PORT: String(port), AGENT_BOARD_INGEST_TOKEN: '', AGENT_BOARD_MODE: '' }, stdio: 'ignore' });
  t.after(() => srv.kill());
  let es;
  for (let i = 0; i < 50 && !es; i++) es = await fetch(`http://127.0.0.1:${port}/events`).catch(() => new Promise((r) => setTimeout(r, 100)));
  let text = '';
  const got = {};
  for await (const b of es.body) {
    text += Buffer.from(b).toString();
    const parts = text.split('\n\n');
    text = parts.pop();
    for (const p of parts) { const m = p.startsWith('data: ') && JSON.parse(p.slice(6)); if (m && m.type === 'agent') got[m.agent.id] = m.agent; }
    if (got.s1 && got.s2 && got.s3) break;
  }
  assert.strictEqual(got.s1.git.dirty, 0);
  assert.strictEqual(got.s2.git, undefined);
  assert.deepStrictEqual([got.s3.git.branch, got.s3.git.dirty], ['main', 0]);
});
