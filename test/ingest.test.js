'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { parseEvents } = require('../lib/ingest');

const KEY = 'ingest-test';
const ROOT = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ab-ing-'));

async function start(t, env = {}) {
  const dir = tmp();
  // Ledig port fra systemet: en tilfeldig kan være opptatt (AirPlay på macOS svarer 403 på 5000).
  const port = await new Promise((r) => { const n = net.createServer().listen(0, '127.0.0.1', () => { const p = n.address().port; n.close(() => r(p)); }); });
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, HOME: dir, AGENT_STATUS_DIR: dir, PORT: String(port), AGENT_BOARD_INGEST_TOKEN: KEY, AGENT_BOARD_MODE: '', ...env }, stdio: 'ignore' });
  t.after(() => srv.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(base + '/sw.js').then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const post = (body, key = KEY) => fetch(base + '/api/events', { method: 'POST', headers: key ? { Authorization: 'Bearer ' + key } : {}, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const state = (headers = {}) => fetch(base + '/api/state', { headers }).then((r) => r.json());
  return { dir, port, base, post, state, srv };
}

async function until(fn) {
  for (let i = 0; i < 60; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('ga opp å vente');
}

test('validering: typer, lengder, id-er og lenker', () => {
  const bad = (o) => assert.ok(parseEvents(JSON.stringify({ agent_id: 'a', ...o })).error, JSON.stringify(o).slice(0, 80));
  bad({ agent_id: '' }); bad({ agent_id: '.token' }); bad({ agent_id: 7 }); bad({ agent_id: 'x'.repeat(121) });
  bad({ status: 'hacket' }); bad({ step: 'x'.repeat(5001) }); bad({ step: {} }); bad({ url: 'javascript:alert(1)' });
  bad({ ts: 'i går' }); bad({ todos: [{ content: 'x', status: '"><b>' }] }); bad({ todos: [null] });
  bad({ sub: { type: 'x' } }); bad({ git: { branch: 'm', dirty: '<b>' } });
  for (const s of ['', '{', '[]', 'null', '[1]', '{"step":"uten id"}']) assert.ok(parseEvents(s).error, s);
  assert.deepStrictEqual(parseEvents('{"session_id":"s","parent":null,"transcript_path":"/x","nytt":1}'), { events: [{ session_id: 's' }], ignored: ['transcript_path', 'nytt'] });
});

test('POST /api/events skriver til statusmappen og vises i /api/state', async (t) => {
  const s = await start(t);
  const r = await s.post([{ agent_id: 'x/y', name: 'Jobb', status: 'working', step: 'æøå' }, { session_id: 's1', source: 'claude-code', project: 'p', git: { branch: 'main', upstream: true, ahead: 1, behind: 0, dirty: 2 } }]);
  assert.deepStrictEqual([r.status, await r.json()], [200, { ok: true, count: 2, ignored: [] }]);
  assert.ok(fs.existsSync(path.join(s.dir, 'x_y.jsonl')), 'filnavnet går gjennom safeId');
  const agents = await until(async () => { const { agents: a } = await s.state(); return a.length === 2 && a; });
  assert.strictEqual(agents.find((a) => a.id === 'x/y').step, 'æøå');
  assert.strictEqual(agents.find((a) => a.id === 's1').git.ahead, 1);

  // Alt eller ingenting
  assert.strictEqual((await s.post([{ agent_id: 'ok' }, { agent_id: 'feil', status: 'x' }])).status, 400);
  assert.ok(!fs.existsSync(path.join(s.dir, 'ok.jsonl')));
  assert.strictEqual((await s.post('x'.repeat(300 * 1024))).status, 413);
});

test('krever egen nøkkel, også lokalt, og er av uten nøkkel', async (t) => {
  const s = await start(t);
  assert.strictEqual((await s.post({ agent_id: 'a' }, null)).status, 401);
  assert.strictEqual((await s.post({ agent_id: 'a' }, 'feil')).status, 401);
  assert.strictEqual((await s.post({ agent_id: 'a' }, fs.readFileSync(path.join(s.dir, '.token'), 'utf8'))).status, 401, 'nøkkelen til nettsiden gjelder ikke her');
  const off = await start(t, { AGENT_BOARD_INGEST_TOKEN: '' });
  assert.strictEqual((await off.post({ agent_id: 'a' }, 'x')).status, 404);
});

test('ødelagte forespørsler feller ikke serveren', async (t) => {
  const s = await start(t);
  const raw = (head) => new Promise((resolve, reject) => {
    let out = '';
    net.connect(s.port, '127.0.0.1').on('data', (d) => (out += d)).on('end', () => resolve(out)).on('error', reject).write(head + '\r\nConnection: close\r\n\r\n');
  });
  assert.match(await raw('GET // HTTP/1.1\r\nHost: x'), /^HTTP\/1.1 400/);
  assert.match(await raw('GET / HTTP/1.1\r\nHost: x\r\nCookie: ab_token=%'), /^HTTP\/1.1 400/);
  // Like mange tegn som nøkkelen, men flere bytes
  assert.match(await raw(`GET /?token=${encodeURIComponent('æ'.repeat(24))} HTTP/1.1\r\nHost: x`), /^HTTP\/1.1 401/);
  assert.ok((await s.state()).agents);
});

test('servermodus: nøkkel også fra localhost, og ingen handlinger på maskinen', async (t) => {
  const s = await start(t, { AGENT_BOARD_MODE: 'server' });
  assert.strictEqual((await fetch(s.base + '/api/state')).status, 401);
  const h = { 'x-token': fs.readFileSync(path.join(s.dir, '.token'), 'utf8') };
  assert.ok((await s.state(h)).agents);
  const call = (p, body) => fetch(s.base + p, { method: 'POST', headers: h, body: JSON.stringify(body || {}) });

  await s.post({ session_id: '12345678-abcd', source: 'claude-code', cwd: s.dir });
  await until(async () => (await s.state(h)).agents.length);
  const r = await call('/api/resume', { id: '12345678-abcd' });
  assert.deepStrictEqual([r.status, (await r.json()).error], [400, 'Virker bare når boardet kjører på Macen din']);
  assert.strictEqual((await call('/api/update')).status, 409);

  const reader = (await fetch(s.base + '/events', { headers: h })).body.getReader();
  let txt = '';
  while (!/data: .*\n\n/.test(txt)) txt += Buffer.from((await reader.read()).value).toString();
  await reader.cancel();
  const snap = JSON.parse(/data: (.*)\n\n/.exec(txt)[1]);
  assert.deepStrictEqual([snap.canResume, snap.update.canUpdate], [false, false]);

  s.srv.kill('SIGTERM');
  assert.deepStrictEqual(await new Promise((r2) => s.srv.on('exit', (...a) => r2(a))), [0, null]);
});
