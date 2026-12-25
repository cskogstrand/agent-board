// Kommandoer for å styre boardet:
//   agent-board up       start i bakgrunnen (på Mac også ved innlogging) + HTTPS via Tailscale + skriv ut mobil-lenke og QR
//   agent-board up --own-name   (Mac) gi boardet en egen Tailscale-node som heter agent-board. Kjøres én gang.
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
// Boardets egen Tailscale-node (up --own-name). Mappa har nodens private nøkkel. READY finnes når oppsettet er fullført.
const NAME = 'agent-board';
const TS_LABEL = 'no.agent-board.tailscale';
const TS_DIR = path.join(path.resolve(DIR), '.tailscale');
const SOCK = path.join(TS_DIR, 'ts.sock');
const READY = path.join(TS_DIR, 'ready');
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

// Macens egen node. Appen først: Homebrews tailscale i PATH hører til boardets egen node.
function tsBin() {
  for (const b of [TS_APP, 'tailscale']) {
    try { execFileSync(b, ['version'], { stdio: 'ignore', timeout: 5000 }); return b; } catch {}
  }
  return null;
}

function tsStatus(ts, pre = []) {
  try { return JSON.parse(execFileSync(ts, [...pre, 'status', '--json'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; }
}
const hostOf = (st) => ((st && st.Self && st.Self.DNSName) || '').replace(/\.$/, '') || null;
const tsHost = (ts) => hostOf(tsStatus(ts));

// ---------- egen node ----------
const ownNode = () => launchd.supported && fs.existsSync(READY);
const ownPre = ['--socket=' + SOCK];

// Mappa med både tailscaled og tailscale: CLI-en i Mac-appen er i en sandkasse og når ikke sokkelen vår.
function tsdDir() {
  return (process.env.PATH || '').split(':').find((d) => path.isAbsolute(d) && ['tailscaled', 'tailscale'].every((b) => fs.existsSync(path.join(d, b))));
}

// I userspace-modus sender tailscaled alle porter Serve ikke tar, videre til 127.0.0.1. Uten sandkassen når hele
// tailneten alt som lytter lokalt på Macen. «localhost» i en sandkasseregel er alle adressene til Macen, så uten UDP 41641
// (porten til Tailscale-appen) når noden ikke Macens egen node direkte: da går alt via et relé.
function tsdJob(dir) {
  const sandbox = `(version 1)(allow default)(deny network-outbound (remote ip "localhost:*"))(allow network-outbound (remote tcp "localhost:${PORT}"))(allow network-outbound (remote udp "localhost:41641"))`;
  return {
    label: TS_LABEL,
    args: ['/usr/bin/sandbox-exec', '-p', sandbox, path.join(dir, 'tailscaled'), '--tun=userspace-networking', '--statedir=' + TS_DIR, '--socket=' + SOCK, '--port=0'],
    log: '/dev/null', // launchd roterer ikke. Se loggen med «tailscale --socket=… debug daemon-logs».
    env: { TS_LOGS_DIR: TS_DIR },
  };
}

// Statusen når noden svarer og er ferdig med å starte, ellers det siste den svarte (null: ingenting).
async function ownStatus(ts, tries = 1) {
  let st = null;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, 250));
    st = tsStatus(ts, ownPre);
    if (st && !['', 'NoState', 'Starting'].includes(st.BackendState || '') && (st.BackendState !== 'Running' || hostOf(st))) break;
  }
  return st;
}
const running = (st) => !!st && st.BackendState === 'Running';

function noTailscaled() {
  bad('Fant ikke tailscaled. Kjør «brew install tailscale», og så «agent-board up --own-name» igjen.');
  warn('Ikke kjør «brew services start tailscale»: det starter en node til for hele Macen, ved siden av Tailscale-appen.');
}

// Gir vertsnavnet når boardet er delt på sin egen node, ellers null. Faller aldri tilbake til Macens egen node.
async function upOwn(setup) {
  const dir = tsdDir();
  if (!dir) { noTailscaled(); return null; }
  // sun_path på macOS er 104 byte med avsluttende null.
  if (Buffer.byteLength(SOCK) > 103) { bad(`Stien til statusmappen er for lang for en sokkel på macOS: ${SOCK}`); return null; }
  fs.mkdirSync(TS_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(TS_DIR, 0o700);
  const ts = path.join(dir, 'tailscale');
  const job = tsdJob(dir);
  if (!launchd.current(job)) {
    await launchd.stop(TS_LABEL);
    fs.rmSync(path.join(TS_DIR, 'tailscaled.log'), { force: true }); // fra 0.17.0, som ikke hadde noe tak på loggen
    const err = launchd.load(job);
    if (err) { bad('launchd ville ikke starte tailscaled: ' + err); return null; }
  }
  let st = await ownStatus(ts, 60);
  if (!st) { bad(`Boardets egen Tailscale-node svarer ikke. Se hvorfor med «launchctl print gui/${process.getuid()}/${TS_LABEL}».`); return null; }
  if (!setup && !running(st)) { bad(`Boardets egen Tailscale-node er ikke tilkoblet (${st.BackendState}). Kjør «agent-board up --own-name» for å logge inn igjen.`); return null; }

  const run = (...a) => {
    const r = spawnSync(ts, [...ownPre, ...a], { stdio: 'inherit' });
    if (r.status !== 0) bad(`«tailscale ${a.join(' ')}» feilet på boardets egen node. Rett opp, og kjør «agent-board up${setup ? ' --own-name' : ''}» igjen.`);
    return r.status === 0;
  };
  if (setup) console.log(c(2, '… logger inn boardets egen node (åpne lenken hvis den viser en)'));
  // Stengt til begge rutene er på plass. Porten selv må også gå via Serve: rått kommer trafikken fra 127.0.0.1 uten
  // proxy-headere, og da slipper serveren den inn uten nøkkel.
  const shared = (setup ? run('up', '--hostname=' + NAME, '--accept-dns=false', '--shields-up') : run('set', '--shields-up=true'))
    && run('serve', '--bg', '--http=' + PORT, String(PORT))
    && run('serve', '--bg', String(PORT))
    && run('set', '--shields-up=false');
  if (!shared) return null;

  st = await ownStatus(ts, 60);
  const host = running(st) && hostOf(st);
  if (!host) { bad('Boardets egen node er satt opp, men jeg fant ikke navnet. Kjør «agent-board up --own-name» igjen.'); return null; }
  fs.writeFileSync(READY, '');
  ok('Delt i tailneten med HTTPS på boardets egen node');
  checkName(host);
  return host;
}

function checkName(host) {
  if (host.split('.')[0] === NAME) return;
  warn(`Noden heter ${host.split('.')[0]}, ikke ${NAME}: navnet var opptatt i tailneten.`);
  warn(`Fjern eller gi nytt navn til den andre på https://login.tailscale.com/admin/machines, sett navnet på denne til ${NAME}, og kjør «agent-board url».`);
}

// Første gang: sjekk at adressen svarer (sertifikatet lages ved første besøk), og si hvordan den gamle ruta fjernes.
function finishSetup(host) {
  console.log(c(2, '… sjekker adressen (sertifikatet kan ta et minutt første gang)'));
  const r = spawnSync('curl', ['-fsS', '-o', '/dev/null', '--max-time', '90', `https://${host}/sw.js`], { encoding: 'utf8' });
  if (r.status !== 0) {
    warn(`https://${host} svarer ikke ennå: ${(r.stderr || String(r.error || '')).trim()}`);
    warn('Den gamle adressen er urørt. Prøv «agent-board up --own-name» igjen om litt.');
    return;
  }
  ok('Den nye adressen svarer');
  const mac = tsBin();
  if (!mac) return;
  console.log(`
  Den gamle ruta på Macens eget navn står fortsatt. Når mobilen er flyttet, fjerner du den med:

    ${mac} serve --https=443 off

  Kjør den bare hvis 443 på Macens navn ikke brukes til noe annet: den slår av alt der. Se etter med «${mac} serve status».
`);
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

async function up(args = []) {
  const setup = args.includes('--own-name');
  if (setup && !launchd.supported) { bad('--own-name virker bare på Mac.'); process.exit(1); }
  if (!(await startServer())) process.exit(1);
  if (setup || ownNode()) {
    const host = await upOwn(setup);
    if (!host) process.exit(1);
    printUrl(host);
    if (setup) finishSetup(host);
    return;
  }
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
  if (launchd.supported && await launchd.stop(TS_LABEL)) ok('Boardets egen Tailscale-node er stoppet. «agent-board up» starter den igjen');
  if (ownNode()) return; // 443 på Macens egen node kan tilhøre noe annet nå
  const ts = tsBin();
  if (ts) {
    const r = spawnSync(ts, ['serve', '--https=443', 'off'], { encoding: 'utf8' });
    if (r.status === 0) ok('Tailscale-delingen er slått av'); else warn('Fikk ikke slått av Tailscale-delingen: ' + (r.stderr || r.stdout || '').trim());
  }
}

const servesBoard = (r) => r.status === 0 && new RegExp(`(127\\.0\\.0\\.1|localhost):${PORT}\\b`).test(r.stdout || '');

async function statusOwn() {
  const dir = tsdDir();
  if (!dir) return noTailscaled();
  const ts = path.join(dir, 'tailscale');
  const st = await ownStatus(ts);
  if (!running(st)) return bad(`Boardets egen Tailscale-node ${st ? `er ikke tilkoblet (${st.BackendState})` : 'svarer ikke'}. Kjør «agent-board up».`);
  if (!servesBoard(spawnSync(ts, [...ownPre, 'serve', 'status'], { encoding: 'utf8' }))) return warn('Ikke delt på boardets egen node (kjør «agent-board up»)');
  ok(`Delt i tailneten på egen node: https://${hostOf(st)}`);
  checkName(hostOf(st));
}

async function status() {
  const alive = await ping();
  (alive ? ok : bad)(alive ? `Serveren kjører på http://localhost:${PORT}` : 'Serveren kjører ikke');
  if (ownNode()) return statusOwn();
  const ts = tsBin();
  if (ts) {
    const r = spawnSync(ts, ['serve', 'status'], { encoding: 'utf8' });
    const shared = servesBoard(r);
    const host = tsHost(ts);
    (shared ? ok : warn)(shared ? `Delt i tailneten: https://${host}` : 'Ikke delt via Tailscale (kjør «agent-board up»)');
  }
}

async function url() {
  if (ownNode()) {
    const dir = tsdDir();
    if (!dir) { noTailscaled(); process.exit(1); }
    const st = await ownStatus(path.join(dir, 'tailscale'));
    if (!running(st) || !hostOf(st)) { bad('Boardets egen Tailscale-node svarer ikke. Kjør «agent-board up».'); process.exit(1); }
    checkName(hostOf(st));
    return printUrl(hostOf(st));
  }
  const ts = tsBin();
  const host = ts && tsHost(ts);
  if (!host) { bad('Fant ikke Tailscale-navnet til maskinen.'); process.exit(1); }
  printUrl(host);
}

module.exports = { up, down, status, url };
