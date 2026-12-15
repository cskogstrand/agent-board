#!/usr/bin/env node
// Rapporter status fra script og CI-jobber som en agent kjører.
//
//   agent-status working "Bygger docker-image" --name build
//   agent-status done --name build
//   agent-status run --name "tester" -- npm test
//   agent-status run --name "CI #812" --source ci --url https://github.com/... -- gh run watch 812 --exit-status
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { DIR, REMOTE, send, findSession, safeId, projectName, oneLine } = require('../lib/common');

const STATUSES = ['working', 'waiting', 'blocked', 'done', 'error', 'idle'];
const USAGE = `Bruk:
  agent-status <status> [tekst] [--name N] [--step S] [--detail D] [--url U] [--source script|ci] [--parent ØKT-ID] [--id ID]
  agent-status run [--name N] [--url U] [--source script|ci] -- <kommando ...>

Status: ${STATUSES.join(', ')}
Kjøres scriptet fra en Claude Code-økt, kobles det automatisk til agenten som jobber i samme mappe.`;

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.cmd = argv.slice(i + 1); break; }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i++; }
    } else o._.push(a);
  }
  return o;
}

const o = parse(process.argv.slice(2));
const mode = o._[0];
if (!mode || o.help) { console.log(USAGE); process.exit(mode ? 0 : 1); }

const cwd = process.cwd();
// Foreldre-agent: eksplisitt, ellers Claude Code-økten (hvis den er kjent for boardet), ellers siste aktive økt i mappen.
const envSid = process.env.CLAUDE_CODE_SESSION_ID;
const knownEnv = envSid && (REMOTE || fs.existsSync(path.join(DIR, safeId(envSid) + '.jsonl'))) ? envSid : null;
const parent = o.parent || process.env.AGENT_STATUS_PARENT || knownEnv || findSession(cwd) || undefined;
const source = o.source === 'ci' ? 'ci' : 'script';

function idFor(name) {
  return o.id || `${source}-${safeId(name)}-${(parent || 'solo').slice(0, 8)}`;
}

// Én om gangen, så «ferdig» aldri kommer fram før «kjører».
let sending = Promise.resolve();
function emit(name, fields) {
  const id = idFor(name);
  const ev = Object.assign({ ts: new Date().toISOString(), source, agent_id: id, name, parent, cwd, project: projectName(cwd), url: o.url }, fields);
  return (sending = sending.then(() => send(id, ev)));
}

if (mode === 'run') {
  const cmd = o.cmd || [];
  if (!cmd.length) { console.error(USAGE); process.exit(1); }
  const name = o.name || path.basename(cmd[0]);
  const t0 = Date.now();
  const tail = [];
  const keep = (chunk) => {
    for (const l of chunk.toString().split('\n')) if (l.trim()) tail.push(l);
    while (tail.length > 25) tail.shift();
  };
  emit(name, { status: 'working', task: o.task || oneLine(cmd.join(' '), 300), step: 'Kjører…', detail: '' });
  const child = spawn(cmd[0], cmd.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { process.stdout.write(d); keep(d); });
  child.stderr.on('data', (d) => { process.stderr.write(d); keep(d); });
  let ended = false;
  const fin = async (code, err) => {
    if (ended) return; // både error og close kan komme
    ended = true;
    const s = Math.round((Date.now() - t0) / 1000);
    const dur = s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
    if (err) tail.push(String(err.message || err));
    await emit(name, {
      status: code === 0 ? 'done' : 'error',
      step: code === 0 ? `OK på ${dur}` : `Feilet (kode ${code}) etter ${dur}`,
      detail: tail.join('\n').slice(-4000),
      exit_code: code,
    });
    process.exit(code == null ? 1 : code);
  };
  child.on('error', (e) => fin(127, e));
  child.on('close', (code) => fin(code));
} else {
  if (!STATUSES.includes(mode)) { console.error(`Ukjent status «${mode}».\n\n` + USAGE); process.exit(1); }
  const name = o.name || path.basename(cwd);
  const f = { status: mode };
  if (o._[1]) f[mode === 'working' && !o.step ? 'task' : 'step'] = o._.slice(1).join(' ');
  if (o.task) f.task = o.task;
  if (o.step) f.step = o.step;
  if (o.detail) f.detail = o.detail;
  emit(name, f);
}
