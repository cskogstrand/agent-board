// Kommandoer for å styre boardet:
//   agent-board up       start i bakgrunnen (på Mac også ved innlogging) + HTTPS via Tailscale + skriv ut mobil-lenke og QR
//   agent-board down     stopp serveren og Tailscale-delingen
//   agent-board status   er den oppe? hvilken adresse?
//   agent-board url      skriv ut mobil-lenken og QR-koden igjen
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, execFileSync, spawnSync } = require('child_process');
const { DIR, ensureDir } = require('./common');
const launchd = require('./launchd');

const PORT = Number(process.env.PORT) || 4777;
const PIDFILE = path.join(DIR, '.server.pid');
const LOG = path.join(DIR, '.server.log');
const SCRIPT = path.join(__dirname, '..', 'server.js');
const TS_APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

const c = (n, s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s);
const ok = (s) => console.log(c(32, '✓ ') + s);
const warn = (s) => console.log(c(33, '! ') + s);
const bad = (s) => console.log(c(31, '✗ ') + s);

function token() {
  try { return fs.readFileSync(path.join(DIR, '.token'), 'utf8').trim(); } catch { return ''; }
}

function ping() {
  return new Promise((res) => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/api/state', timeout: 800 }, (x) => { x.resume(); res(x.statusCode === 200); });
    r.on('error', () => res(false));
    r.on('timeout', () => { r.destroy(); res(false); });
  });
}

function tsBin() {
  for (const b of ['tailscale', TS_APP]) {
    try { execFileSync(b, ['version'], { stdio: 'ignore', timeout: 5000 }); return b; } catch {}
  }
  return null;
}

function tsHost(ts) {
  try {
    const st = JSON.parse(execFileSync(ts, ['status', '--json'], { encoding: 'utf8', timeout: 8000 }));
    return ((st.Self && st.Self.DNSName) || '').replace(/\.$/, '') || null;
  } catch { return null; }
}

function has(bin) {
  return spawnSync('which', [bin], { stdio: 'ignore' }).status === 0;
}

function printUrl(host) {
  const t = token();
  const url = `https://${host}/?token=${t}`;
  console.log('\n  ' + c(1, 'Mobil:') + '   ' + url);
  console.log('  ' + c(1, 'Mac:') + '     http://localhost:' + PORT + '\n');
  if (has('qrencode')) {
    spawnSync('qrencode', ['-t', 'ANSIUTF8', '-m', '2', url], { stdio: 'inherit' });
    console.log('  Skann koden med kameraet, og velg «Legg til på Hjem-skjerm».\n');
  } else {
    console.log(c(2, '  Tips: brew install qrencode – da får du en QR-kode her som du kan skanne med mobilen.\n'));
  }
}

async function waitFor(want) {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if ((await ping()) === want) return true;
  }
  return false;
}

async function startLaunchd() {
  if (await ping()) {
    if (launchd.loaded()) { ok(`Serveren kjører allerede på port ${PORT}, og starter ved innlogging`); return true; }
    stopPid(); // startet av en eldre versjon eller etter en oppdatering: la launchd overta
    if (!(await waitFor(false))) { bad(`Noe annet svarer på port ${PORT}. Stopp det, og kjør «agent-board up» igjen.`); return false; }
  }
  await launchd.stop();
  try { fs.unlinkSync(PIDFILE); } catch {}
  const err = launchd.start(SCRIPT, LOG);
  if (err) { bad('launchd ville ikke starte serveren: ' + err); return false; }
  if (await waitFor(true)) { ok(`Serveren startet, og starter igjen ved innlogging. Logg: ${LOG}`); return true; }
  bad(`Serveren startet ikke. Se ${LOG}`);
  return false;
}

async function startServer() {
  ensureDir();
  if (launchd.supported) return startLaunchd();
  if (await ping()) { ok(`Serveren kjører allerede på port ${PORT}`); return true; }
  const out = fs.openSync(LOG, 'a');
  const child = spawn(process.execPath, [SCRIPT], { detached: true, stdio: ['ignore', out, out], env: process.env });
  child.unref();
  fs.writeFileSync(PIDFILE, String(child.pid));
  if (await waitFor(true)) { ok(`Serveren startet (pid ${child.pid}), logg: ${LOG}`); return true; }
  bad(`Serveren startet ikke. Se ${LOG}`);
  return false;
}

async function stopServer() {
  if (launchd.supported) {
    if (await launchd.stop()) { ok('Serveren er stoppet, og starter ikke lenger ved innlogging'); return; }
    // En pid-fil fra før en omstart kan peke på et helt annet program.
    if (!(await ping())) { warn('Serveren kjørte ikke.'); try { fs.unlinkSync(PIDFILE); } catch {} return; }
  }
  stopPid();
}

function stopPid() {
  let pid;
  try { pid = Number(fs.readFileSync(PIDFILE, 'utf8')); } catch {}
  if (!pid) { warn('Fant ingen server startet med «agent-board up».'); return; }
  try { process.kill(pid, 'SIGTERM'); ok(`Serveren stoppet (pid ${pid})`); } catch { warn('Serveren kjørte ikke.'); }
  try { fs.unlinkSync(PIDFILE); } catch {}
}

async function up() {
  if (!(await startServer())) process.exit(1);
  console.log(c(2, '… finner Tailscale'));
  const ts = tsBin();
  if (!ts) { warn('Fant ikke tailscale-kommandoen. Boardet virker lokalt på http://localhost:' + PORT); return; }
  console.log(c(2, `… kjører «${ts} serve --bg ${PORT}» (første gang kan den be deg slå på HTTPS – følg lenken den viser)`));
  // Vis Tailscales egen utdata direkte, så eventuelle lenker og spørsmål kommer frem.
  const r = spawnSync(ts, ['serve', '--bg', String(PORT)], { stdio: 'inherit', timeout: 5 * 60 * 1000 });
  if (r.error && r.error.code === 'ETIMEDOUT') { bad('tailscale serve svarte ikke på 5 minutter. Prøv å kjøre «tailscale serve --bg ' + PORT + '» selv.'); return; }
  if (r.status !== 0) {
    bad('tailscale serve feilet (se meldingen over). Rett opp, og kjør «agent-board up» igjen.');
    return;
  }
  const host = tsHost(ts);
  if (!host) { warn('Tailscale-deling er satt opp, men jeg fant ikke maskinnavnet. Kjør «tailscale serve status».'); return; }
  ok('Delt i tailneten med HTTPS');
  printUrl(host);
}

async function down() {
  await stopServer();
  const ts = tsBin();
  if (ts) {
    const r = spawnSync(ts, ['serve', '--https=443', 'off'], { encoding: 'utf8' });
    if (r.status === 0) ok('Tailscale-delingen er slått av'); else warn('Fikk ikke slått av Tailscale-delingen: ' + (r.stderr || r.stdout || '').trim());
  }
}

async function status() {
  const running = await ping();
  (running ? ok : bad)(running ? `Serveren kjører på http://localhost:${PORT}` : 'Serveren kjører ikke');
  const ts = tsBin();
  if (ts) {
    const r = spawnSync(ts, ['serve', 'status'], { encoding: 'utf8' });
    const shared = r.status === 0 && new RegExp(`127\\.0\\.0\\.1:${PORT}|localhost:${PORT}`).test(r.stdout || '');
    const host = tsHost(ts);
    (shared ? ok : warn)(shared ? `Delt i tailneten: https://${host}` : 'Ikke delt via Tailscale (kjør «agent-board up»)');
  }
}

async function url() {
  const ts = tsBin();
  const host = ts && tsHost(ts);
  if (!host) { bad('Fant ikke Tailscale-navnet til maskinen.'); process.exit(1); }
  printUrl(host);
}

module.exports = { up, down, status, url };
