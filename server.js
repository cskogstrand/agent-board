#!/usr/bin/env node
// Agent Board – lokal server som følger statusmappen og strømmer hendelser til nettsiden (SSE).
//
//   agent-board                 bare på denne Macen: http://localhost:4777
//   agent-board --tailscale     også fra mobilen, men bare via Tailscale (anbefalt), krever nøkkel
//   agent-board --lan           også fra mobilen på hjemmenettet og Tailscale, krever nøkkel
//   agent-board --open          åpner nettleseren ved oppstart
//   agent-board up|down|status|url   se agent-board --help
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { DIR, ensureDir, append, oneLine, systemPrompt, threadRoot, subagentDesc, gitStatus } = require('./lib/common');
const { MAX_BODY, parseEvents } = require('./lib/ingest');
const { applyPlan } = require('./lib/plan');
const { needCount } = require('./lib/count');

const args = process.argv.slice(2);

// Underkommandoer: up / down / status / url
const SUB = ['up', 'down', 'status', 'url'];
if (args[0] === 'help' || args.includes('--help') || args.includes('-h')) {
  console.log(`Agent Board

  agent-board up        start i bakgrunnen (på Mac også ved innlogging), del via Tailscale (HTTPS) og vis mobil-lenke + QR
  agent-board up --own-name   (Mac) gi boardet en egen Tailscale-node: https://agent-board.<tailnet>.ts.net
  agent-board down      stopp serveren og Tailscale-delingen
  agent-board status    vis om den kjører og hvor
  agent-board url       vis mobil-lenken og QR-koden igjen

  agent-board           kjør i forgrunnen (bare lokalt)
  agent-board --tailscale | --lan | --open`);
  return;
}
// Servermodus (Docker): alt som virker på maskinen boardet kjører på, er av, og alle må ha nøkkel.
const SERVER = process.env.AGENT_BOARD_MODE === 'server';
if (SUB.includes(args[0])) {
  if (SERVER) { console.error(`«${args[0]}» er ikke tilgjengelig i servermodus.`); process.exit(1); }
  require('./lib/ctl')[args[0]](args.slice(1)).catch((e) => { console.error(e); process.exit(1); });
  return;
}
const TS = !SERVER && args.includes('--tailscale');
const LAN = SERVER || args.includes('--lan') || TS;
const CAN_RESUME = !SERVER && process.platform === 'darwin';
const PORT = Number(process.env.PORT) || 4777;
const MAX_EVENTS = 80; // per agent
const FEED_MAX = 400;

ensureDir();
const push = require('./lib/push').create(DIR);
const notifier = require('./lib/notify').create({
  file: path.join(DIR, '.settings.json'),
  presence: !SERVER && process.platform === 'darwin' ? require('./lib/notify').macPresence : null,
  deliver: (msg) => { broadcast({ type: 'notify', msg }); return push.send({ ...msg, badge: needCount(agents, shelf) }).catch(() => {}); },
});
const updater = require('./lib/update').create(undefined, undefined, !SERVER);

// Tilgangsnøkkel for tilgang utenfra (mobil). Lagres så lenken på mobilen fortsetter å virke.
const TOKEN_FILE = path.join(DIR, '.token');
let TOKEN = '';
try { TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
if (!TOKEN) { TOKEN = crypto.randomBytes(18).toString('base64url'); fs.writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 }); }

// ---------- tilstand ----------
const agents = new Map();
// Arkiv: archived = skjult av deg, kept = hentet fram selv om den er avsluttet. Begge er id -> tidspunkt,
// og gjelder bare til agenten får en ny hendelse (se index.html).
const ARCHIVE_FILE = path.join(DIR, '.archived.json');
let shelf = { archived: {}, kept: {} };
try { const f = JSON.parse(fs.readFileSync(ARCHIVE_FILE, 'utf8')); if (f && f.archived) shelf = { archived: f.archived, kept: f.kept || {} }; } catch {}
const files = new Map(); // filnavn -> { offset, rest }
const feed = [];
const clients = new Set();

function newAgent(id, ev) {
  return {
    id, source: ev.source || 'script', name: ev.name || ev.project || id, project: ev.project,
    status: 'idle', statusSince: ev.ts, started: ev.ts, updated: ev.ts,
    task: '', taskStarted: null, tasks: [], step: '', detail: '', todos: [], files: [],
    events: [], errors: 0, subagents: [],
  };
}

function apply(fileId, ev, live) {
  if (!ev || typeof ev !== 'object') return;
  ev.ts = ev.ts || new Date().toISOString();
  const id = ev.agent_id || ev.session_id || fileId;
  let a = agents.get(id);
  const isNew = !a;
  if (!a) agents.set(id, (a = newAgent(id, ev)));
  a.file = fileId;
  a.updated = ev.ts;
  // Prosjektet settes av første hendelse: en økt som cd-er rundt skal ikke bytte gruppe.
  for (const k of ['source', 'name', 'title', 'cwd', 'parent', 'url', 'transcript_path', 'session_id']) if (ev[k]) a[k] = ev[k];
  if (a.source === 'claude-code' && a.project) a.name = a.project;
  subagent(a, ev);
  // Eldre hendelser kan ha systemmeldinger som oppgave (hooken filtrerer dem nå).
  const sys = ev.task && systemPrompt(ev.task);
  if (sys) { ev.step = sys; delete ev.task; delete ev.kind; }
  const first = isNew ? a.source !== 'claude-code' && ev.status === 'working' : !!ev.task && !a.tasks.length; // ny samtale eller jobb
  if (ev.task && ev.task !== a.task) {
    a.task = ev.task; a.taskStarted = ev.ts; a.files = []; a.lastMessage = undefined;
    a.tasks.unshift({ text: ev.task, ts: ev.ts }); a.tasks.length = Math.min(a.tasks.length, 6);
  }
  const prevStatus = a.status;
  if (ev.status) {
    if (ev.status !== a.status) a.statusSince = ev.ts;
    a.status = ev.status;
  }
  // «Claude needs your permission to use Bash» sier ikke hva. Verktøysteget rett før (PreToolUse) gjør det.
  // Venter den allerede (et spørsmål, en plan), beholdes det steget.
  const vague = ev.kind === 'permission' && /needs your permission/i.test(ev.step || '') && a.step && a.step !== 'Tenker…'
    && (prevStatus === 'working' || prevStatus === 'waiting');
  if (vague && prevStatus === 'working') a.step = 'Trenger godkjenning: ' + a.step.replace(/^\[[^\]]*\] /, '');
  else if (ev.step && !vague && !(ev.kind === 'note' && a.status === 'waiting')) a.step = ev.step; // notater (subagent ferdig o.l.) skjuler ikke det den venter på
  if (ev.detail !== undefined) a.detail = ev.detail;
  // En ferdig plan hører til forrige oppgave. En uferdig beholdes: du kan ha svart på et spørsmål midt i den.
  if (ev.task && a.todos.every((x) => x.status === 'completed')) a.todos = [];
  if (Array.isArray(ev.todos)) a.todos = ev.todos;
  else if (ev.plan) a.todos = applyPlan(a.todos, ev.plan);
  if (ev.file && !a.files.includes(ev.file)) { a.files.push(ev.file); if (a.files.length > 40) a.files.shift(); }
  if (ev.last_message) a.lastMessage = ev.last_message;
  if (ev.git) a.git = ev.git;
  if (ev.exit_code !== undefined) a.exitCode = ev.exit_code;
  if (ev.status === 'error') a.errors++;
  if (ev.kind === 'plan') { if (live) broadcast({ type: 'agent', agent: a }); return; } // ikke i aktivitetsloggen
  const slim = { ts: ev.ts, status: ev.status, step: ev.step || (ev.task ? 'Ny oppgave: ' + ev.task : ''), kind: ev.kind };
  a.events.push(slim);
  if (a.events.length > MAX_EVENTS) a.events.splice(0, a.events.length - MAX_EVENTS);

  const fItem = Object.assign({ id, name: a.name, source: a.source }, slim);
  feed.push(fItem);
  if (feed.length > FEED_MAX) feed.splice(0, feed.length - FEED_MAX);

  if (live) {
    if (first && a.status === 'working') notify(a, true);
    else if (ev.status && ev.status !== prevStatus && !isNew) notify(a);
    broadcast({ type: 'agent', agent: a });
    broadcast({ type: 'event', event: fItem, isNew });
  }
}

// Subagenter lever inne i økta de tilhører. Hooken sender beskrivelsen (sub.desc) ved start og stopp.
function subagent(a, ev) {
  if (!ev.sub) {
    if (['done', 'idle', 'ended'].includes(ev.status)) for (const s of a.subagents) if (s.status === 'working') s.status = 'done';
    return;
  }
  let s = a.subagents.find((x) => x.id === ev.sub.id);
  if (!s) {
    // Eldre hendelser har ikke sub.desc: les den fra Claude Codes egen meta-fil for subagenten.
    s = { id: ev.sub.id, type: ev.sub.type, desc: subagentDesc(a.transcript_path, ev.sub.id), started: ev.ts };
    a.subagents.push(s);
    if (a.subagents.length > 12) a.subagents.shift();
  }
  if (ev.sub.desc) s.desc = ev.sub.desc;
  s.updated = ev.ts;
  s.status = ev.sub_done ? 'done' : 'working';
  if (ev.kind === 'tool' && ev.step) s.step = ev.step.replace(/^\[[^\]]*\] /, '');
}

// ---------- varsler (push virker også når appen på mobilen er lukket; lib/notify.js avgjør når) ----------
function humanize(step) {
  const m = /needs your permission to use (\S+)/i.exec(step || '');
  if (m) return `Vil bruke ${m[1]} og venter på godkjenning`;
  if (/waiting for your input/i.test(step || '')) return 'Venter på svar fra deg';
  return (step || '').replace(/^Trenger godkjenning: /, 'Vil gjøre: ');
}
function notify(a, started) {
  const find = (id) => [...agents.values()].find((p) => p.id === id || p.session_id === id);
  const parent = a.parent && find(a.parent);
  let who = a, what, body, kind;
  if (parent && parent !== a && a.source !== 'claude-code') { // undersesjoner varsles som vanlige økter
    if (a.status !== 'error') return; // script/CI som lykkes, varsles ikke
    who = parent; kind = 'error'; what = `${a.name} feilet`; body = a.step || 'Se utdata';
  } else if (started) { kind = 'start'; what = 'startet'; body = a.task || a.step; }
  else if (a.status === 'waiting' || a.status === 'blocked') { kind = 'need'; what = 'trenger deg'; body = humanize(a.step) || 'Venter på deg'; }
  else if (a.status === 'error') { kind = 'error'; what = 'noe feilet'; body = a.step || 'Se detaljer'; }
  else if (a.status === 'done') { kind = 'done'; what = 'ferdig'; body = a.lastMessage || a.task || ''; }
  else return;
  // tag = trådens rot: et nytt varsel i samme tråd erstatter det forrige. id = agenten som trenger deg.
  const since = a.statusSince, at = Date.parse(since);
  notifier.add({
    key: a.id, kind, at, sub: !!parent && parent !== a, took: at - Date.parse(a.taskStarted || a.started),
    current: () => agents.get(a.id) === a && a.statusSince === since,
    msg: { title: `${who.name}: ${what}`, body: oneLine(body, 160), id: who.id, tag: threadRoot(who, find).id },
  }).catch((e) => console.warn('Varsel feilet', e.message));
}
setInterval(() => notifier.flush().catch((e) => console.warn('Varsel feilet', e.message)), 20000);

function readFile(name, live) {
  if (!name.endsWith('.jsonl') || name.startsWith('.')) return;
  const full = path.join(DIR, name);
  let st;
  try { st = fs.statSync(full); } catch { files.delete(name); return; }
  let f = files.get(name);
  if (!f) files.set(name, (f = { offset: 0, rest: '' }));
  if (st.size < f.offset) { f.offset = 0; f.rest = ''; } // filen ble tømt/rotert
  if (st.size === f.offset) return;
  const fd = fs.openSync(full, 'r');
  const len = st.size - f.offset;
  const b = Buffer.alloc(len);
  fs.readSync(fd, b, 0, len, f.offset);
  fs.closeSync(fd);
  f.offset = st.size;
  const text = f.rest + b.toString('utf8');
  const lines = text.split('\n');
  f.rest = lines.pop(); // ufullstendig siste linje venter til neste runde
  const fileId = name.replace(/\.jsonl$/, '');
  for (const l of lines) {
    if (!l.trim()) continue;
    try { apply(fileId, JSON.parse(l), live); } catch {}
  }
}

function scan(live) {
  let names = [];
  try { names = fs.readdirSync(DIR); } catch {}
  names.sort((x, y) => mtime(x) - mtime(y));
  for (const n of names) readFile(n, live);
  // Slettede filer: fjern agentene deres fra boardet.
  for (const n of [...files.keys()]) {
    if (names.includes(n)) continue;
    files.delete(n);
    const fid = n.replace(/\.jsonl$/, '');
    for (const [id, a] of agents) if (a.file === fid) { agents.delete(id); delete shelf.archived[id]; delete shelf.kept[id]; if (live) broadcast({ type: 'remove', id }); }
  }
}
function mtime(n) { try { return fs.statSync(path.join(DIR, n)).mtimeMs; } catch { return 0; } }

scan(false);
const pending = new Map();
try {
  fs.watch(DIR, (_evt, name) => {
    if (!name) return scan(true);
    clearTimeout(pending.get(name));
    pending.set(name, setTimeout(() => { pending.delete(name); readFile(String(name), true); }, 40));
  });
} catch (e) { console.warn('fs.watch virker ikke her, bruker bare polling:', e.message); }
setInterval(() => scan(true), 2000); // sikkerhetsnett om watch mister noe

// ---------- SSE ----------
function broadcast(msg) {
  const data = 'data: ' + JSON.stringify(msg) + '\n\n';
  for (const c of clients) c.write(data);
}
setInterval(() => { for (const c of clients) c.write('data: {"type":"ping"}\n\n'); }, 20000);

// ---------- git-status ----------
// Hooken sender git-status bare når en tur er ferdig. Commit og push skjer også utenfor økta (terminalen, en annen økt),
// så spør git på nytt mens noen ser på. Ikke når hendelser kan komme utenfra: da er mappene kanskje på en annen maskin.
let gitBusy = false;
async function refreshGit() {
  if (SERVER || INGEST_TOKEN || gitBusy || !clients.size) return;
  gitBusy = true;
  try {
    for (const cwd of new Set([...agents.values()].filter((a) => a.git).map((a) => a.cwd))) {
      const now = await gitStatus(cwd);
      if (!now && fs.existsSync(cwd)) continue; // git feilet eller brukte for lang tid: behold det vi vet
      for (const a of agents.values()) {
        if (a.cwd !== cwd || !a.git) continue;
        // Flere økter deler mappa: nye endringer er en annens, så antallet kan bare synke til økta selv melder noe nytt.
        // shortcut: teller filer, ikke hvilke. Lagre filnavnene hvis andres filer fortsatt forvirrer.
        const git = now && { ...now, dirty: Math.min(now.dirty, a.git.dirty) };
        if (JSON.stringify(a.git) === JSON.stringify(git)) continue;
        a.git = git; // undefined når mappa er slettet (en ryddet worktree)
        broadcast({ type: 'agent', agent: a });
      }
    }
  } finally { gitBusy = false; }
}
setInterval(refreshGit, 20000);

// ---------- tilgang ----------
function isLocal(req) {
  if (SERVER) return false; // en omvendt proxy på samme maskin ser også lokal ut
  const ra = req.socket.remoteAddress || '';
  // Trafikk via en proxy (f.eks. tailscale serve) kommer fra 127.0.0.1, men er ikke lokal.
  const proxied = req.headers['x-forwarded-for'] || req.headers['tailscale-user-login'] || req.headers['forwarded'];
  return !proxied && (ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1');
}
function cookieToken(req) {
  const m = /(?:^|;\s*)ab_token=([^;]+)/.exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : '';
}
function authorized(req, url) {
  if (isLocal(req) && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return true;
  return sameToken(url.searchParams.get('token') || cookieToken(req) || req.headers['x-token'], TOKEN);
}
// Hasher først: timingSafeEqual kaster når lengdene er ulike.
function sameToken(given, want) {
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return !!given && !!want && crypto.timingSafeEqual(h(given), h(want));
}

// ---------- hendelser fra andre maskiner ----------
// Egen nøkkel: en maskin som bare skal rapportere, får ikke lese boardet, og omvendt.
const INGEST_TOKEN = process.env.AGENT_BOARD_INGEST_TOKEN || '';
function ingest(req, res) {
  const refuse = (code, error) => { res.setHeader('Connection', 'close'); send(res, code, { error }); req.resume(); };
  if (!INGEST_TOKEN) return refuse(404, 'Mottak av hendelser er ikke slått på (AGENT_BOARD_INGEST_TOKEN)');
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization || '');
  if (!sameToken(m && m[1], INGEST_TOKEN)) return refuse(401, 'Ugyldig nøkkel');
  const chunks = [];
  let size = 0;
  req.on('data', (d) => {
    if (size > MAX_BODY) return;
    size += d.length;
    if (size > MAX_BODY) { chunks.length = 0; refuse(413, 'For stor forespørsel'); } else chunks.push(d);
  });
  req.on('end', () => {
    if (size > MAX_BODY) return;
    const r = parseEvents(Buffer.concat(chunks).toString('utf8'));
    if (r.error) return send(res, 400, { error: r.error });
    // Samme vei som hooken lokalt: fila i statusmappen. fs.watch tar resten.
    try { for (const ev of r.events) append(ev.agent_id || ev.session_id, ev); } catch (e) { console.error(e); return send(res, 500, { error: 'Kunne ikke lagre' }); }
    send(res, 200, { ok: true, count: r.events.length, ignored: r.ignored });
  });
}

// ---------- fortsett økt i Terminal på Macen ----------
function shq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function resume(a, cb) {
  if (!CAN_RESUME) return cb(new Error('Virker bare når boardet kjører på Macen din'));
  if (!a || a.source !== 'claude-code' || !/^[A-Za-z0-9-]{8,64}$/.test(a.session_id || '')) return cb(new Error('Ukjent økt'));
  if (!a.cwd || !fs.existsSync(a.cwd)) return cb(new Error('Mappen finnes ikke lenger'));
  const f = path.join(os.tmpdir(), `agent-board-resume-${a.session_id}.command`);
  fs.writeFileSync(f, `#!/bin/zsh -l\ncd ${shq(a.cwd)} && exec claude --resume ${a.session_id}\n`, { mode: 0o755 });
  execFile('open', [f], (err) => cb(err));
}

// ---------- HTTP ----------
const PUB = path.join(__dirname, 'public');
const INDEX = path.join(PUB, 'index.html');
// Filer som må kunne hentes uten nøkkel (iOS/Android henter dem uten cookies). Inneholder ingen data.
const PUBLIC_FILES = {
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
  '/icons/icon-512.png': ['icons/icon-512.png', 'image/png'],
  '/icons/maskable-512.png': ['icons/maskable-512.png', 'image/png'],
  '/icons/apple-touch-icon.png': ['icons/apple-touch-icon.png', 'image/png'],
  '/apple-touch-icon.png': ['icons/apple-touch-icon.png', 'image/png'],
  '/favicon.ico': ['icons/favicon-32.png', 'image/png'],
  '/icons/favicon-32.png': ['icons/favicon-32.png', 'image/png'],
  '/fonts/schibsted-grotesk-latin-wght-normal.woff2': ['fonts/schibsted-grotesk-latin-wght-normal.woff2', 'font/woff2'],
  '/fonts/schibsted-grotesk-latin-ext-wght-normal.woff2': ['fonts/schibsted-grotesk-latin-ext-wght-normal.woff2', 'font/woff2'],
};
function manifest(withToken) {
  return {
    name: 'Agent Board',
    short_name: 'Agenter',
    description: 'Hva alle agentene dine jobber med, live.',
    id: '/',
    // Appen på hjemskjermen har egne cookies på iOS, så nøkkelen følger med i start-adressen.
    start_url: withToken ? '/?token=' + encodeURIComponent(TOKEN) : '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#EDF0EB',
    theme_color: '#EDF0EB',
    lang: 'no',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
const LOGIN_PAGE = `<!DOCTYPE html><html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0f1115"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"><title>Agent Board</title>
<style>body{margin:0;background:#0f1115;color:#e6e8ee;font:16px/1.5 -apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}
form{max-width:340px;width:100%}img{width:64px;border-radius:14px}input,button{width:100%;box-sizing:border-box;font:inherit;padding:12px;border-radius:10px;border:1px solid #2a2f3a;background:#171a21;color:inherit;margin-top:10px}
button{background:#4c8dff;border-color:#4c8dff;color:#fff;font-weight:600}p{color:#8b92a3;font-size:14px}</style></head>
<body><form method="get" action="/"><img src="/icons/icon-192.png" alt=""><h2>Agent Board</h2>
<p>Lim inn tilgangsnøkkelen som <code>agent-board</code> skrev ut (eller som ligger i <code>.token</code> i statusmappen).</p>
<input name="token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Tilgangsnøkkel" required><button>Logg inn</button></form></body></html>`;
// POST med JSON fra samme opphav (hindrer at andre nettsider kan trigge handlinger).
function postJson(req, res, fn) {
  const origin = req.headers.origin;
  let originHost = '';
  try { originHost = origin ? new URL(origin).host : ''; } catch {}
  if (origin && originHost !== (req.headers.host || '')) return send(res, 403, { error: 'Feil opphav' });
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 4096) req.destroy(); });
  req.on('end', () => {
    let b = {};
    try { b = JSON.parse(body) || {}; } catch {}
    fn(b);
  });
}
function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  // En ødelagt adresse eller cookie skal gi 400, ikke felle serveren.
  try { handle(req, res); } catch (e) { if (res.headersSent) res.destroy(); else send(res, 400, { error: 'Ugyldig forespørsel' }); }
});
function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/api/events') return ingest(req, res);
  if (req.method === 'GET' && PUBLIC_FILES[url.pathname]) {
    const [f, type] = PUBLIC_FILES[url.pathname];
    return fs.readFile(path.join(PUB, f), (e, b) => {
      if (e) return send(res, 404, { error: 'Ikke funnet' });
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': f === 'sw.js' ? 'no-cache' : 'public, max-age=86400' });
      res.end(b);
    });
  }
  const ok = authorized(req, url);
  if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
    const withToken = ok && !isLocal(req);
    return send(res, 200, manifest(withToken), 'application/manifest+json; charset=utf-8');
  }
  if (!ok) return send(res, 401, LOGIN_PAGE, 'text/html; charset=utf-8');

  // Første besøk med ?token= setter en cookie, så lenken kan bokmerkes uten nøkkel.
  if (url.searchParams.get('token')) {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `ab_token=${encodeURIComponent(TOKEN)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`);
    if (url.pathname === '/') { res.writeHead(302, { Location: '/' }); return res.end(); }
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return fs.readFile(INDEX, 'utf8', (e, b) => (e ? send(res, 500, String(e)) : send(res, 200, b.replace('__VERSION__', updater.state().version), 'text/html; charset=utf-8')));
  }
  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    res.write('data: ' + JSON.stringify({ type: 'snapshot', agents: [...agents.values()], feed: feed.slice(-150), shelf, update: updater.state(), dir: DIR, canResume: CAN_RESUME, settings: notifier.get(), canAway: notifier.canAway }) + '\n\n');
    clients.add(res);
    refreshGit();
    req.on('close', () => clients.delete(res));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, { agents: [...agents.values()] });
  if (req.method === 'POST' && url.pathname === '/api/resume') {
    return postJson(req, res, (b) => resume(agents.get(b.id), (err) => (err ? send(res, 400, { error: err.message }) : send(res, 200, { ok: true }))));
  }
  if (req.method === 'GET' && url.pathname === '/api/push/key') return send(res, 200, { key: push.publicKey });
  if (req.method === 'POST' && url.pathname === '/api/push/subscribe') {
    return postJson(req, res, (b) => (push.subscribe(b) ? send(res, 200, { ok: true }) : send(res, 400, { error: 'Ugyldig abonnement' })));
  }
  if (req.method === 'POST' && url.pathname === '/api/push/unsubscribe') {
    return postJson(req, res, (b) => { push.unsubscribe(b.endpoint); send(res, 200, { ok: true }); });
  }
  if (req.method === 'POST' && url.pathname === '/api/push/test') {
    return postJson(req, res, () => push.send({ title: 'Agent Board', body: 'Varsler virker.', id: '', badge: needCount(agents, shelf) })
      .then((codes) => send(res, 200, { ok: codes.some((c) => c >= 200 && c < 300), codes })));
  }
  if (req.method === 'POST' && url.pathname === '/api/settings') {
    return postJson(req, res, (b) => {
      try { if (!notifier.set(b)) return send(res, 400, { error: 'Ugyldig innstilling' }); } catch { return send(res, 500, { error: 'Kunne ikke lagre innstillingene' }); }
      broadcast({ type: 'settings', settings: notifier.get() });
      send(res, 200, { ok: true });
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/update/check') {
    return postJson(req, res, () => checkUpdate().then((u) => send(res, 200, u)));
  }
  if (req.method === 'POST' && url.pathname === '/api/update') {
    return postJson(req, res, () => updater.update().then(
      (v) => { send(res, 200, { ok: true, version: v }); restart(); },
      (e) => send(res, 409, { error: e.message })));
  }
  if (req.method === 'POST' && url.pathname === '/api/archive') {
    return postJson(req, res, (b) => {
      const ids = (Array.isArray(b.ids) ? b.ids : []).filter((id) => agents.has(id));
      if (!ids.length) return send(res, 400, { error: 'Ukjent agent' });
      const now = new Date().toISOString();
      const [from, to] = b.archived === false ? [shelf.archived, shelf.kept] : [shelf.kept, shelf.archived];
      for (const id of ids) { delete from[id]; to[id] = now; }
      try { fs.writeFileSync(ARCHIVE_FILE, JSON.stringify(shelf)); } catch (e) { return send(res, 500, { error: 'Kunne ikke lagre arkivet' }); }
      broadcast({ type: 'shelf', shelf });
      send(res, 200, { ok: true });
    });
  }
  send(res, 404, { error: 'Ikke funnet' });
}

const isTs = (ip) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
const ipv4 = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
let hosts = ['127.0.0.1'];
if (TS) {
  const t = ipv4.filter(isTs);
  if (!t.length) { console.error('Fant ingen Tailscale-adresse (100.x.x.x). Er Tailscale tilkoblet?'); process.exit(1); }
  hosts = hosts.concat(t);
} else if (LAN) hosts = ['0.0.0.0'];

let pendingListen = hosts.length;
const servers = [];
for (const h of hosts) {
  const srv = h === hosts[0] ? server : http.createServer(server.listeners('request')[0]);
  servers.push(srv);
  let tries = 0;
  // Ved omstart etter oppdatering kan den gamle prosessen holde porten et øyeblikk til.
  srv.on('error', (e) => {
    if (e.code !== 'EADDRINUSE' || ++tries > 20) throw e;
    setTimeout(() => srv.listen(PORT, h), 250);
  });
  srv.listen(PORT, h, () => { if (--pendingListen === 0) ready(); });
}

// ---------- versjon og oppdatering ----------
async function checkUpdate() {
  const before = JSON.stringify(updater.state());
  await updater.check();
  const u = updater.state();
  if (JSON.stringify(u) !== before) broadcast({ type: 'update', update: u });
  return u;
}
setTimeout(checkUpdate, 5000);
setInterval(checkUpdate, 6 * 3600e3);

// Start en ny prosess med den nye koden og avslutt denne. Den nye skriver til samme logg og overtar pid-fila,
// så «agent-board down» fortsatt stopper den.
function restart() {
  console.log('Oppdatert. Starter på nytt…');
  setTimeout(() => {
    for (const srv of servers) { srv.close(); srv.closeAllConnections(); }
    if (require('./lib/launchd').managed) process.exit(0); // KeepAlive starter den nye koden
    const child = require('child_process').spawn(process.execPath, [__filename, ...args.filter((a) => a !== '--open')], {
      detached: true, stdio: ['ignore', 'inherit', 'inherit'], env: process.env,
    });
    child.unref();
    try { fs.writeFileSync(path.join(DIR, '.server.pid'), String(child.pid)); } catch {}
    process.exit(0);
  }, 300);
}
function ready() {
  console.log(`Agent Board følger ${DIR}`);
  if (SERVER) {
    // Nøkkelen skrives ikke ut: containerlogger havner gjerne i et loggsystem.
    console.log(`  Servermodus på port ${PORT}. Nøkkelen til nettsiden ligger i ${TOKEN_FILE}`);
    if (!INGEST_TOKEN) console.warn('  AGENT_BOARD_INGEST_TOKEN er ikke satt: serveren tar ikke imot hendelser.');
    return;
  }
  console.log(`  Denne Macen:  http://localhost:${PORT}`);
  if (LAN) {
    for (const ip of ipv4.filter((ip) => !TS || isTs(ip))) console.log(`  ${isTs(ip) ? 'Tailscale:  ' : 'Hjemmenett: '}  http://${ip}:${PORT}/?token=${TOKEN}`);
    console.log('  Åpne lenken én gang på mobilen – deretter husker den nøkkelen.');
  }
  if (args.includes('--open')) execFile('open', [`http://localhost:${PORT}`], () => {});
}
// Som PID 1 i en container stopper ikke Node på SIGTERM av seg selv.
if (SERVER) for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
