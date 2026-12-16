// Felles hjelpere for hook, CLI og server.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const DIR = process.env.AGENT_STATUS_DIR || path.join(os.homedir(), 'agent-status');
const SESSIONS = path.join(DIR, '.sessions');
const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // en økt regnes som aktiv i mappen i 6 timer etter siste hendelse

function ensureDir() {
  fs.mkdirSync(SESSIONS, { recursive: true });
}

function safeId(s) {
  return String(s).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'ukjent';
}

function append(id, ev) {
  ensureDir();
  ev.ts = ev.ts || new Date().toISOString();
  fs.appendFileSync(path.join(DIR, safeId(id) + '.jsonl'), JSON.stringify(ev) + '\n');
}

// Boardet på en annen maskin: med AGENT_BOARD_URL satt sendes hendelser dit i stedet for til lokal fil.
// Svarer det ikke, skrives hendelsen lokalt, og .remote-error sier hvorfor.
const REMOTE = (process.env.AGENT_BOARD_URL || '').replace(/\/+$/, '');
const REMOTE_TIMEOUT_MS = 1500;
const REMOTE_PAUSE_MS = 30e3;
async function send(id, ev) {
  ev.ts = ev.ts || new Date().toISOString();
  if (!REMOTE) return append(id, ev);
  const errFile = path.join(DIR, '.remote-error');
  try {
    // Verktøysteg kommer tett: ikke la hvert av dem vente på en server som nettopp var nede.
    if (ev.kind === 'tool' && Date.now() - mtimeMs(errFile) < REMOTE_PAUSE_MS) return append(id, ev);
    const r = await fetch(REMOTE + '/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (process.env.AGENT_BOARD_INGEST_TOKEN || '') },
      body: JSON.stringify(ev),
      redirect: 'error',
      signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    fs.rmSync(errFile, { force: true });
  } catch (e) {
    append(id, ev);
    fs.writeFileSync(errFile, `${new Date().toISOString()} ${REMOTE}: ${(e.cause && e.cause.message) || e.message}\n`);
  }
}
function mtimeMs(f) { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }

function cwdKey(cwd) {
  return crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex');
}

// Husker hvilken Claude Code-økt som sist var aktiv i en mappe,
// slik at script/CI som agenten starter kan knyttes til riktig agent.
function rememberSession(cwd, sid) {
  if (!cwd || !sid) return;
  ensureDir();
  fs.writeFileSync(path.join(SESSIONS, cwdKey(cwd)), sid);
}

function forgetSession(cwd, sid) {
  if (!cwd) return;
  const f = path.join(SESSIONS, cwdKey(cwd));
  try {
    if (fs.readFileSync(f, 'utf8').trim() === sid) fs.unlinkSync(f);
  } catch {}
}

function findSession(cwd) {
  let d = path.resolve(cwd || process.cwd());
  for (;;) {
    const f = path.join(SESSIONS, cwdKey(d));
    try {
      const st = fs.statSync(f);
      if (Date.now() - st.mtimeMs < SESSION_TTL_MS) {
        const sid = fs.readFileSync(f, 'utf8').trim();
        if (sid) return sid;
      }
    } catch {}
    const p = path.dirname(d);
    if (p === d) return null;
    d = p;
  }
}

function gitRoot(cwd) {
  let d = cwd ? path.resolve(cwd) : null;
  while (d) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const p = path.dirname(d);
    if (p === d) return null;
    d = p;
  }
  return null;
}

// Prosjektet er repoet, ikke mappen: en git worktree (.git er en fil «gitdir: <repo>/.git/worktrees/x») hører til hovedrepoet.
function projectName(cwd) {
  if (!cwd) return 'ukjent';
  const root = gitRoot(cwd);
  if (!root) {
    // Hjemmemappa eller en samlemappe rett under den (~/projects) er ikke et prosjekt: vis stien.
    const home = os.homedir(), d = path.resolve(cwd);
    return d === home || path.dirname(d) === home ? '~' + d.slice(home.length) : path.basename(d);
  }
  try {
    const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(fs.readFileSync(path.join(root, '.git'), 'utf8'));
    if (m) return path.basename(m[1]);
  } catch {}
  return path.basename(root);
}

// Økter som Claude-appen startet fra en annen økt (start_session): appen lagrer «spawnedFrom» i sine øktfiler.
// Returnerer forelderens Claude Code-økt-id, eller undefined.
const APP_SESSIONS = process.env.AGENT_BOARD_APP_SESSIONS || path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions');
function appParent(sid, dir = APP_SESSIONS) {
  try {
    for (const acc of fs.readdirSync(dir)) for (const org of fs.readdirSync(path.join(dir, acc))) {
      const d = path.join(dir, acc, org);
      for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f);
        // Bare nylig endrede filer: oppslaget skjer når økten starter, og mappa kan være stor.
        if (!f.endsWith('.json') || Date.now() - fs.statSync(p).mtimeMs > 30 * 60e3) continue;
        const txt = fs.readFileSync(p, 'utf8');
        if (!txt.includes(sid)) continue;
        const o = JSON.parse(txt);
        if (o.cliSessionId !== sid || !o.spawnedFrom || !/^local_[\w-]+$/.test(o.spawnedFrom.sessionId || '')) continue;
        return JSON.parse(fs.readFileSync(path.join(d, o.spawnedFrom.sessionId + '.json'), 'utf8')).cliSessionId || undefined;
      }
    }
  } catch {}
  return undefined;
}

function oneLine(s, max) {
  s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// Meldinger som Claude Code selv legger inn som «prompt» (bakgrunnsjobber, andre økter, systemet).
// Gir et kort steg å vise i stedet, eller null for en ekte prompt fra brukeren.
function systemPrompt(text) {
  const m = /^\s*<([a-z][\w-]*)[\s>]/.exec(String(text || ''));
  if (!m) return null;
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text);
  if (m[1] === 'task-notification') return 'Bakgrunnsjobb: ' + oneLine(summary ? summary[1] : 'ferdig', 120);
  if (m[1] === 'agent-message' || m[1] === 'cross-session-message') return 'Melding fra en annen økt';
  if (m[1] === 'bash-input') return 'Du kjørte en kommando';
  return 'Systemmelding';
}

// Leser slutten av et Claude Code-transkript: siste tekstsvar fra Claude, samtalens navn
// og spørsmålet desktop-appen viser (wrap_up med «ask») hvis siste tur endte med et.
function readTranscript(p) {
  const out = {};
  try {
    const st = fs.statSync(p);
    const len = Math.min(st.size, 512 * 1024);
    const fd = fs.openSync(p, 'r');
    const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, st.size - len);
    fs.closeSync(fd);
    const lines = b.toString('utf8').split('\n');
    let turn = true; // fortsatt i siste tur (etter brukerens siste melding)
    for (let k = lines.length - 1; k >= 0 && !(out.text && out.title && !turn); k--) {
      let o;
      try { o = JSON.parse(lines[k]); } catch { continue; }
      if (!out.title && o.type === 'custom-title' && o.customTitle) out.title = o.customTitle;
      const c = o.message && o.message.content;
      if (o.type === 'user' && (typeof c === 'string' || (Array.isArray(c) && !c.some((x) => x.type === 'tool_result')))) turn = false;
      if (o.type !== 'assistant' || !o.message) continue;
      if (turn && !out.ask && Array.isArray(c)) {
        const w = c.find((x) => x.type === 'tool_use' && x.name === 'mcp__ccd_turn__wrap_up' && x.input && x.input.ask);
        if (w) out.ask = w.input.ask;
      }
      if (out.text) continue;
      const txt = Array.isArray(c) ? c.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : typeof c === 'string' ? c : '';
      if (txt.trim()) out.text = txt.trim().slice(0, 1500);
    }
  } catch {}
  return out;
}

// Claude Code lagrer hver subagent ved siden av forelderens transkript: <økt>/subagents/agent-<agent_id>.meta.json
// har «description» fra Agent-kallet; første linje i agent-<agent_id>.jsonl er prompten den fikk.
function subagentDesc(transcriptPath, agentId) {
  if (!transcriptPath || !/^[\w-]+$/.test(String(agentId || ''))) return '';
  const base = path.join(path.dirname(transcriptPath), path.basename(transcriptPath, '.jsonl'), 'subagents', 'agent-' + agentId);
  try { const d = JSON.parse(fs.readFileSync(base + '.meta.json', 'utf8')).description; if (d) return oneLine(d, 100); } catch {}
  try {
    const fd = fs.openSync(base + '.jsonl', 'r');
    const b = Buffer.alloc(8192);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    fs.closeSync(fd);
    const c = JSON.parse(b.toString('utf8', 0, n).split('\n')[0]).message.content;
    return oneLine(typeof c === 'string' ? c : (c.find((x) => x.type === 'text') || {}).text, 100);
  } catch {}
  return '';
}

// `git status --porcelain=v2 --branch` -> { branch, upstream, ahead, behind, dirty }. upstream: finnes en sporingsgren.
function parseGitStatus(out) {
  const g = { branch: '', upstream: false, ahead: 0, behind: 0, dirty: 0 };
  for (const l of String(out).split('\n')) {
    let m;
    if ((m = /^# branch\.head (.+)/.exec(l))) g.branch = m[1];
    else if (l.startsWith('# branch.upstream ')) g.upstream = true;
    else if ((m = /^# branch\.ab \+(\d+) -(\d+)/.exec(l))) { g.ahead = +m[1]; g.behind = +m[2]; }
    else if (l && !l.startsWith('#') && !l.startsWith('!')) g.dirty++;
  }
  return g;
}

// Git-status for mappa, eller undefined utenfor et repo, uten git eller ved tidsavbrudd.
async function gitStatus(cwd) {
  if (!cwd) return undefined;
  try {
    const { stdout } = await promisify(execFile)('git', ['--no-optional-locks', 'status', '--porcelain=v2', '--branch'], { cwd, timeout: 1500, maxBuffer: 16 * 1024 * 1024 });
    return parseGitStatus(stdout);
  } catch { return undefined; }
}

// Øverste forelder i en tråd av undersesjoner. find(id) slår opp en agent på id eller session_id.
function threadRoot(a, find) {
  for (let i = 0, p; i < 10 && a.parent && (p = find(a.parent)) && p !== a; i++) a = p; // grense mot sykler
  return a;
}

module.exports = { DIR, REMOTE, ensureDir, safeId, append, send, rememberSession, forgetSession, findSession, projectName, appParent, oneLine, readTranscript, systemPrompt, subagentDesc, parseGitStatus, gitStatus, threadRoot };
