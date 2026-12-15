'use strict';
// Hook og agent-status mot en server på en annen maskin (AGENT_BOARD_URL).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ab-rem-'));
const exists = (dir, f) => fs.existsSync(path.join(dir, f));

async function board(t, handler) {
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d)).on('end', () => { got.push({ url: req.url, auth: req.headers.authorization, ev: JSON.parse(b) }); handler(req, res); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  return { got, url: `http://127.0.0.1:${srv.address().port}/` };
}

function run(file, args, dir, env, input) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(ROOT, file), ...args], { cwd: dir, env: { ...process.env, AGENT_STATUS_DIR: dir, AGENT_BOARD_APP_SESSIONS: path.join(dir, 'none'), AGENT_BOARD_INGEST_TOKEN: 'k', ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('close', (code) => resolve({ code, ms: Date.now() - t0 }));
    p.stdin.end(input ? JSON.stringify(input) : '');
  });
}
const hook = (dir, url, h) => run('hooks/agent-board-hook.js', [], dir, { AGENT_BOARD_URL: url }, { session_id: 's1', cwd: dir, ...h });
const ok = (_req, res) => res.end('{"ok":true}');

test('hooken sender til serveren, med det den leser lokalt, og skriver ikke lokal fil', async (t) => {
  const b = await board(t, ok);
  const dir = tmp();
  const tp = path.join(dir, 't.jsonl');
  fs.writeFileSync(tp, [{ type: 'custom-title', customTitle: 'Navnet' }, { type: 'assistant', message: { content: [{ type: 'text', text: 'Svaret' }] } }].map((x) => JSON.stringify(x)).join('\n'));
  await hook(dir, b.url, { hook_event_name: 'Stop', transcript_path: tp });
  assert.deepStrictEqual([b.got.length, b.got[0].url, b.got[0].auth], [1, '/api/events', 'Bearer k']);
  const { ev } = b.got[0];
  assert.deepStrictEqual([ev.session_id, ev.status, ev.title, ev.last_message], ['s1', 'done', 'Navnet', 'Svaret']);
  assert.ok(ev.ts);
  assert.ok(!exists(dir, 's1.jsonl'));
});

test('serveren er nede eller avviser: lokal fil, og .remote-error sier hvorfor', async (t) => {
  const dir = tmp();
  const r = await hook(dir, 'http://127.0.0.1:1', { hook_event_name: 'UserPromptSubmit', prompt: 'hei' });
  assert.strictEqual(r.code, 0);
  assert.ok(exists(dir, 's1.jsonl') && exists(dir, '.remote-error'));

  const b = await board(t, (_req, res) => { res.statusCode = 401; res.end('nei'); });
  await hook(dir, b.url, { hook_event_name: 'Stop' });
  assert.match(fs.readFileSync(path.join(dir, '.remote-error'), 'utf8'), /HTTP 401 nei/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 's1.jsonl'), 'utf8').trim().split('\n').length, 2);
});

test('en server som henger: hooken gir opp, og verktøysteg venter ikke på den igjen', async (t) => {
  let hang = true;
  const b = await board(t, (req, res) => { if (!hang) ok(req, res); });
  const dir = tmp();
  const r = await hook(dir, b.url, { hook_event_name: 'UserPromptSubmit', prompt: 'hei' });
  assert.ok(exists(dir, 's1.jsonl') && r.ms < 4000, r.ms + ' ms');
  await hook(dir, b.url, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a' } });
  assert.strictEqual(b.got.length, 1, 'verktøysteget prøvde ikke serveren');
  hang = false;
  await hook(dir, b.url, { hook_event_name: 'Stop' });
  assert.strictEqual(b.got.length, 2);
  assert.ok(!exists(dir, '.remote-error'), 'ryddes når serveren svarer');
});

test('agent-status run sender start og slutt i rekkefølge og beholder exit-koden', async (t) => {
  const b = await board(t, (_req, res) => setTimeout(() => res.end('{}'), 100));
  const dir = tmp();
  const r = await run('bin/agent-status.js', ['run', '--name', 'jobb', '--', process.execPath, '-e', 'process.exit(3)'], dir, { AGENT_BOARD_URL: b.url, CLAUDE_CODE_SESSION_ID: 'okt-1' });
  assert.strictEqual(r.code, 3);
  assert.deepStrictEqual(b.got.map((g) => [g.ev.status, g.ev.parent, g.ev.exit_code]), [['working', 'okt-1', undefined], ['error', 'okt-1', 3]]);
  const missing = await run('bin/agent-status.js', ['run', '--', 'finnes-ikke-xyz'], dir, { AGENT_BOARD_URL: b.url });
  assert.strictEqual(missing.code, 127);
  assert.strictEqual(b.got.length, 4);
});
