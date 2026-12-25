'use strict';
// Kjører «agent-board up/down/status/url» mot falske launchctl, tailscale, tailscaled og curl i en midlertidig HOME.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', 'server.js');
const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const mac = { skip: process.platform !== 'darwin' };

async function setup(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-own-')));
  const p = (...a) => path.join(tmp, ...a);
  for (const d of ['bin', 'home', 'jobs', 'status']) fs.mkdirSync(p(d));
  const script = (name, js) => fs.writeFileSync(p('bin', name), `#!${process.execPath}\nconst fs=require('fs'),a=process.argv.slice(2),T=${JSON.stringify(tmp)};\n${js}`, { mode: 0o755 });
  script('launchctl', `
    const f=(l)=>T+'/jobs/'+l.split('/').pop().replace(/\\.plist$/,'');
    fs.appendFileSync(T+'/launchctl.log',a.join(' ')+'\\n');
    if(a[0]==='print')process.exit(fs.existsSync(f(a[1]))?0:113);
    if(a[0]==='bootstrap')fs.writeFileSync(f(a[2]),'');
    if(a[0]==='bootout')fs.rmSync(f(a[1]),{force:true});`);
  const ts = (who) => `
    const own=(a[0]||'').startsWith('--socket=')&&a.shift();
    fs.appendFileSync(T+'/ts.log',(own?'own':'${who}')+' '+a.join(' ')+'\\n');
    const n=own?JSON.parse(fs.readFileSync(T+'/node.json','utf8')):{state:'Running',host:'macen.tail.ts.net'};
    if(own&&!fs.existsSync(T+'/jobs/no.agent-board.tailscale'))process.exit(1);
    if(n.fail&&a.join(' ').startsWith(n.fail))process.exit(1);
    if(a[0]==='up'){n.state='Running';fs.writeFileSync(T+'/node.json',JSON.stringify(n));}
    if(a[0]==='status')console.log(JSON.stringify({BackendState:n.state,Self:{DNSName:n.state==='Running'?n.host+'.':''}}));
    if(a.join(' ')==='serve status')console.log('|-- / proxy http://127.0.0.1:'+process.env.PORT);`;
  script('tailscale', ts('path'));
  script('fake-app', ts('app'));
  script('tailscaled', '');
  script('curl', `fs.appendFileSync(T+'/curl.log',a.join(' '));process.exit(fs.existsSync(T+'/curl-fails')?7:0)`);
  // Den ekte Mac-appen må aldri kalles herfra: den ville endret Serve på maskinen som kjører testene.
  fs.writeFileSync(p('guard.js'), `const cp=require('child_process');for(const f of ['spawnSync','execFileSync']){const o=cp[f];cp[f]=(b,...r)=>o(b===${JSON.stringify(APP)}?${JSON.stringify(p('bin', 'fake-app'))}:b,...r);}`);
  const node = (o) => fs.writeFileSync(p('node.json'), JSON.stringify({ state: 'NeedsLogin', host: 'agent-board.tail.ts.net', ...o }));
  node();
  fs.writeFileSync(p('status', '.token'), 'nokkel');
  const board = http.createServer((q, r) => r.end('{}'));
  await new Promise((r) => board.listen(0, '127.0.0.1', r));
  const port = String(board.address().port);
  fs.writeFileSync(p('jobs', 'no.agent-board'), ''); // serveren kjører alt
  t.after(() => { board.closeAllConnections(); board.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const run = (args, env = {}) => new Promise((res) => {
    const c = spawn(process.execPath, ['-r', p('guard.js'), SERVER, ...args], {
      env: { HOME: p('home'), PATH: p('bin') + ':/usr/bin:/bin', PORT: port, AGENT_STATUS_DIR: p('status'), ...env },
    });
    let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => res({ code, out }));
  });
  const take = () => { try { return fs.readFileSync(p('ts.log'), 'utf8').trim().split('\n'); } catch { return []; } finally { fs.rmSync(p('ts.log'), { force: true }); } };
  const changes = () => take().filter((l) => !/ (status --json|version|serve status)$/.test(l));
  return { p, run, node, port, changes, plist: p('home', 'Library', 'LaunchAgents', 'no.agent-board.tailscale.plist') };
}

test('uten egen node: up og down bruker Macens node som før', mac, async (t) => {
  const s = await setup(t);
  const up = await s.run(['up']);
  assert.strictEqual(up.code, 0, up.out);
  assert.match(up.out, /https:\/\/macen\.tail\.ts\.net\/\?token=nokkel/);
  assert.deepStrictEqual(s.changes(), [`app serve --bg ${s.port}`]);
  assert.ok(!fs.existsSync(s.p('status', '.tailscale')));
  await s.run(['down']);
  assert.deepStrictEqual(s.changes(), ['app serve --https=443 off']);
});

test('--own-name setter opp noden, og up/status/url/down bruker bare den', mac, async (t) => {
  const s = await setup(t);
  const r = await s.run(['up', '--own-name']);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /https:\/\/agent-board\.tail\.ts\.net\/\?token=nokkel/);
  assert.ok(r.out.includes(`${APP} serve --https=443 off`));
  assert.ok(!r.out.includes('opptatt'));
  // Stengt til begge rutene står.
  const serve = [`own serve --bg --http=${s.port} ${s.port}`, `own serve --bg ${s.port}`, 'own set --shields-up=false'];
  assert.deepStrictEqual(s.changes(), ['own up --hostname=agent-board --accept-dns=false --shields-up', ...serve]);
  assert.strictEqual(fs.statSync(s.p('status', '.tailscale')).mode & 0o777, 0o700);
  const x = fs.readFileSync(s.plist, 'utf8');
  for (const want of ['--tun=userspace-networking', '--port=0', `(remote tcp "localhost:${s.port}")`, '<string>/dev/null</string>', '<key>TS_LOGS_DIR</key>']) assert.ok(x.includes(want), want);
  assert.ok(!x.includes('<key>PORT</key>')); // tailscaled ville brukt den som UDP-port

  const up = await s.run(['up']);
  assert.match(up.out, /agent-board\.tail\.ts\.net/);
  assert.ok(!up.out.includes('443 off'));
  assert.deepStrictEqual(s.changes(), ['own set --shields-up=true', ...serve]);
  assert.strictEqual(fs.readFileSync(s.p('launchctl.log'), 'utf8').match(/bootstrap .*tailscale\.plist/g).length, 1); // ikke startet på nytt
  assert.match((await s.run(['status'])).out, /egen node: https:\/\/agent-board\.tail\.ts\.net/);
  assert.match((await s.run(['url'])).out, /agent-board\.tail\.ts\.net\/\?token=/);
  assert.strictEqual((await s.run(['down'])).code, 0);
  assert.deepStrictEqual(s.changes(), []);
  assert.ok(!fs.existsSync(s.plist) && !fs.existsSync(s.p('jobs', 'no.agent-board.tailscale')));
});

test('sier fra når navnet er opptatt', mac, async (t) => {
  const s = await setup(t);
  s.node({ host: 'agent-board-1.tail.ts.net' });
  const r = await s.run(['up', '--own-name']);
  assert.match(r.out, /heter agent-board-1, ikke agent-board/);
  assert.match(r.out, /https:\/\/agent-board-1\.tail\.ts\.net\/\?token=/);
});

test('faller ikke tilbake til Macens node når den egne ikke er tilkoblet', mac, async (t) => {
  const s = await setup(t);
  await s.run(['up', '--own-name']);
  s.node();
  s.changes();
  for (const cmd of ['up', 'url', 'status']) {
    const r = await s.run([cmd]);
    if (cmd !== 'status') assert.strictEqual(r.code, 1);
    assert.ok(!r.out.includes('macen.tail') && !r.out.includes('token='), r.out);
  }
  fs.rmSync(s.p('bin', 'tailscaled'));
  assert.strictEqual((await s.run(['up'])).code, 1);
  assert.deepStrictEqual(s.changes(), []);
});

test('feiler Serve, åpnes noden ikke, og oppsettet regnes ikke som ferdig', mac, async (t) => {
  const s = await setup(t);
  s.node({ fail: 'serve --bg --http' });
  assert.strictEqual((await s.run(['up', '--own-name'])).code, 1);
  assert.ok(!s.changes().some((l) => l.includes('shields-up=false')));
  assert.ok(!fs.existsSync(s.p('status', '.tailscale', 'ready')));
});

test('svarer ikke adressen, vises ikke kommandoen som fjerner den gamle ruta', mac, async (t) => {
  const s = await setup(t);
  fs.writeFileSync(s.p('curl-fails'), '');
  const r = await s.run(['up', '--own-name']);
  assert.match(r.out, /svarer ikke ennå/);
  assert.ok(!r.out.includes('443 off'));
});

test('uten tailscaled, og med for lang sti', mac, async (t) => {
  const s = await setup(t);
  const long = await s.run(['up', '--own-name'], { AGENT_STATUS_DIR: s.p('status', 'x'.repeat(60)) });
  assert.strictEqual(long.code, 1);
  assert.match(long.out, /for lang/);
  fs.rmSync(s.p('bin', 'tailscaled'));
  const r = await s.run(['up', '--own-name']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /brew install tailscale/);
  assert.match(r.out, /Ikke kjør «brew services start tailscale»/);
  assert.deepStrictEqual(s.changes(), []);
});

test('up bytter ut en node som kjører med et eldre oppsett', mac, async (t) => {
  const s = await setup(t);
  await s.run(['up', '--own-name']);
  const now = fs.readFileSync(s.plist, 'utf8');
  fs.writeFileSync(s.plist, now.replace('(allow network-outbound (remote udp "localhost:41641"))', ''));
  assert.notStrictEqual(fs.readFileSync(s.plist, 'utf8'), now);
  assert.strictEqual((await s.run(['up'])).code, 0);
  assert.strictEqual(fs.readFileSync(s.plist, 'utf8'), now);
  assert.strictEqual(fs.readFileSync(s.p('launchctl.log'), 'utf8').match(/^(bootout|bootstrap) .*tailscale(\.plist)?$/gm).map((l) => l.split(' ')[0]).join(), 'bootstrap,bootout,bootstrap');
});

test('sandkassen slipper bare boardets TCP-port og UDP 41641 gjennom til Macens adresser', mac, async (t) => {
  const s = await setup(t);
  await s.run(['up', '--own-name']);
  const profile = /<string>(\(version 1\).*?)<\/string>/.exec(fs.readFileSync(s.plist, 'utf8'))[1];
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => !i.internal && !i.scopeid).map((i) => i.address);
  const other = http.createServer((q, r) => r.end('hemmelig'));
  await new Promise((r) => other.listen(0, r));
  t.after(() => { other.closeAllConnections(); other.close(); });
  const probe = `
    const net=require('net'),dgram=require('dgram');
    const tcp=(p,h)=>new Promise(r=>{const c=net.connect(p,h,()=>{c.destroy();r('ok')}).on('error',e=>r(e.code))});
    const udp=(p,h)=>new Promise(r=>{const c=dgram.createSocket(h.includes(':')?'udp6':'udp4');c.on('error',e=>r(e.code));c.send('x',p,h,e=>{c.close();r(e?e.code:'ok')})});
    (async()=>{const [board,other,...hosts]=JSON.parse(process.argv[1]),o={board:await tcp(board,'127.0.0.1')};
    for(const h of hosts)o[h]=[await tcp(other,h),await udp(41641,h),await udp(other,h),await udp(board,h),await udp(53,h)].join();
    console.log(JSON.stringify(o))})()`;
  const hosts = ['127.0.0.1', '::1', ...lan];
  const out = await new Promise((r) => {
    const c = spawn('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, '-e', probe, JSON.stringify([Number(s.port), other.address().port, ...hosts])], { stdio: ['ignore', 'pipe', 'inherit'] });
    let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', () => r(o));
  });
  t.diagnostic(`${hosts.length} adresser`);
  assert.deepStrictEqual(JSON.parse(out), { board: 'ok', ...Object.fromEntries(hosts.map((h) => [h, 'EPERM,ok,EPERM,EPERM,EPERM'])) });
});

test('nodens tilstand kan ikke hentes over HTTP og blir ikke lest som hendelser', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-own-http-'));
  fs.mkdirSync(path.join(dir, '.tailscale'));
  for (const f of ['tailscaled.state', 'x.jsonl']) fs.writeFileSync(path.join(dir, '.tailscale', f), '{"agent_id":"HEMMELIG","status":"working"}\n');
  const free = http.createServer(); await new Promise((r) => free.listen(0, '127.0.0.1', r));
  const { port } = free.address(); await new Promise((r) => free.close(r));
  const srv = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: port, AGENT_STATUS_DIR: dir, AGENT_BOARD_MODE: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.once('data', r));
  // http.get og ikke fetch: fetch rydder bort «..» før den sender.
  const get = (p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => res({ code: r.statusCode, b })); }).on('error', rej));
  for (const p of ['/.tailscale/tailscaled.state', '/../.tailscale/tailscaled.state', '/%2e%2e/.tailscale/tailscaled.state', '/icons/../../.tailscale/tailscaled.state', '/api/state']) {
    const r = await get(p);
    assert.ok(!r.b.includes('HEMMELIG'), p);
    if (p !== '/api/state') assert.strictEqual(r.code, 404, p);
  }
});
