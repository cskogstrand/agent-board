#!/usr/bin/env node
// Claude Code-hook: leser hook-JSON fra stdin og skriver én statushendelse.
// Feiler aldri høylytt – agenten skal aldri stoppe på grunn av statusboardet.
'use strict';
const fs = require('fs');
const path = require('path');
const { send, rememberSession, forgetSession, projectName, appParent, oneLine, readTranscript, systemPrompt, subagentDesc, gitStatus } = require('../lib/common');
const { planEvent } = require('../lib/plan');

let buf = '';
setTimeout(() => process.exit(0), 4500).unref(); // under de 5 s Claude Code gir hooken; rommer git-status + sending
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (buf += d));
process.stdin.on('end', async () => {
  try {
    await handle(JSON.parse(buf));
  } catch {}
  process.exit(0);
});

function rel(cwd, p) {
  if (!p) return '';
  const r = cwd ? path.relative(cwd, p) : p;
  return r && !r.startsWith('../..') ? r : p;
}

function describeTool(h) {
  const t = h.tool_name || '';
  const i = h.tool_input || {};
  switch (t) {
    case 'Bash':
      return i.description ? oneLine(i.description, 140) : '$ ' + oneLine(i.command, 140);
    case 'Edit':
    case 'MultiEdit':
      return 'Redigerer ' + rel(h.cwd, i.file_path);
    case 'Write':
      return 'Skriver ' + rel(h.cwd, i.file_path);
    case 'Read':
      return 'Leser ' + rel(h.cwd, i.file_path);
    case 'NotebookEdit':
      return 'Redigerer ' + rel(h.cwd, i.notebook_path);
    case 'Grep':
      return 'Søker etter «' + oneLine(i.pattern, 60) + '»';
    case 'Glob':
      return 'Finner filer ' + oneLine(i.pattern, 80);
    case 'WebSearch':
      return 'Søker på nett: ' + oneLine(i.query, 100);
    case 'WebFetch':
      return 'Henter ' + oneLine(i.url, 100);
    case 'Task':
    case 'Agent':
      return 'Subagent: ' + oneLine(i.description || i.subagent_type || '', 100);
    case 'TodoWrite': {
      const a = (i.todos || []).find((x) => x.status === 'in_progress');
      return a ? 'Plan: ' + oneLine(a.activeForm || a.content, 120) : 'Oppdaterer plan';
    }
    case 'AskUserQuestion': {
      const q = (i.questions || [])[0];
      return 'Spør deg: ' + oneLine(q ? q.question : '', 120);
    }
    case 'ExitPlanMode':
      return 'Har en plan klar til godkjenning';
    default:
      if (t.startsWith('mcp__')) return 'MCP: ' + t.split('__').slice(1).join(' › ');
      return t || 'Verktøy';
  }
}

function editedFile(h) {
  const i = h.tool_input || {};
  if (['Edit', 'MultiEdit', 'Write'].includes(h.tool_name)) return rel(h.cwd, i.file_path);
  if (h.tool_name === 'NotebookEdit') return rel(h.cwd, i.notebook_path);
  return undefined;
}

function isNew(transcript) {
  try { return Date.now() - fs.statSync(transcript).birthtimeMs < 5 * 60e3; } catch { return false; }
}

async function handle(h) {
  const sid = h.session_id;
  if (!sid) return;
  const base = {
    source: 'claude-code',
    session_id: sid,
    cwd: h.cwd,
    project: projectName(h.cwd),
    transcript_path: h.transcript_path,
  };
  // Samtalenavnet (/rename eller appens tittel) ligger i transkriptet; les det bare ved sjeldne hendelser.
  const tr = ['SessionStart', 'UserPromptSubmit', 'Stop'].includes(h.hook_event_name) ? readTranscript(h.transcript_path) : {};
  if (tr.title) base.title = oneLine(tr.title, 120);
  // Appen lagrer koblingen litt etter at økten starter, så prøv også ved verktøykall i en ny økt og ved Stop.
  if (['SessionStart', 'UserPromptSubmit', 'Stop'].includes(h.hook_event_name) || (h.hook_event_name === 'PreToolUse' && isNew(h.transcript_path))) base.parent = appParent(sid);
  const sub = h.agent_type ? '[' + h.agent_type + '] ' : '';
  // Hendelser fra en subagent kommer med forelderens session_id, pluss agent_id/agent_type.
  if (h.agent_id || h.agent_type) base.sub = { id: String(h.agent_id || h.agent_type), type: h.agent_type || 'subagent' };
  // Beskrivelsen leses bare ved start og stopp (ved start kan meta-fila mangle; da prompten, ellers fyller stopp inn).
  if (base.sub && /^Subagent(Start|Stop)$/.test(h.hook_event_name)) base.sub.desc = subagentDesc(h.transcript_path, h.agent_id) || undefined;
  let ev = null;

  switch (h.hook_event_name) {
    case 'SessionStart':
      ev = { status: 'idle', step: 'Økt startet' + (h.source ? ' (' + h.source + ')' : '') };
      rememberSession(h.cwd, sid);
      break;
    case 'UserPromptSubmit': {
      const sys = systemPrompt(h.prompt); // bakgrunnsjobber og andre økter er ikke en ny oppgave
      ev = sys ? { status: 'working', step: sys } : { status: 'working', task: oneLine(h.prompt, 400), step: 'Tenker…', kind: 'prompt' };
      rememberSession(h.cwd, sid);
      break;
    }
    case 'PreToolUse':
      ev = {
        status: h.tool_name === 'AskUserQuestion' || h.tool_name === 'ExitPlanMode' ? 'waiting' : 'working',
        step: sub + describeTool(h),
        kind: 'tool',
        tool: h.tool_name,
        file: sub ? undefined : editedFile(h),
      };
      if (!base.sub) Object.assign(ev, planEvent(h.tool_name, h.tool_input)); // en subagents liste er ikke samtalens
      // Planverktøyene er bokføring: ikke la dem skjule hva agenten faktisk gjør.
      if (/^mcp__ccd_turn__/.test(h.tool_name)) { ev.kind = 'plan'; ev.step = undefined; }
      rememberSession(h.cwd, sid);
      break;
    case 'PostToolUse':
      if (h.tool_name === 'AskUserQuestion' || h.tool_name === 'ExitPlanMode') ev = { status: 'working', step: 'Fikk svar fra deg' };
      break;
    case 'PermissionRequest':
      ev = { status: 'waiting', step: 'Trenger godkjenning: ' + describeTool(h), kind: 'permission' };
      break;
    case 'Notification': {
      const msg = oneLine(h.message, 200);
      const typ = h.notification_type || '';
      if (typ === 'permission_prompt' || /permission/i.test(msg)) ev = { status: 'waiting', step: msg, kind: 'permission' };
      else ev = { kind: 'note', step: msg };
      break;
    }
    case 'Stop':
      // Desktop-appen stiller spørsmål i wrap_up-boksen, ikke med AskUserQuestion.
      ev = tr.ask
        ? { status: 'waiting', step: 'Spør deg: ' + oneLine(tr.ask, 120), last_message: tr.text }
        : { status: 'done', step: 'Ferdig – venter på neste instruks', last_message: tr.text };
      break;
    case 'SubagentStart':
      ev = { kind: 'note', step: 'Subagent startet' + (h.agent_type ? ': ' + h.agent_type : '') };
      break;
    case 'SubagentStop':
      ev = { kind: 'note', step: 'Subagent ferdig' + (h.agent_type ? ': ' + h.agent_type : ''), sub_done: true };
      break;
    case 'PreCompact':
      ev = { kind: 'note', step: 'Komprimerer kontekst' };
      break;
    case 'SessionEnd':
      ev = { status: 'ended', step: 'Økt avsluttet' };
      forgetSession(h.cwd, sid);
      break;
  }
  // Git-status etter hver tur (ikke for subagenter: samme mappe, og Stop for dem heter SubagentStop).
  if (ev && ['Stop', 'SessionEnd'].includes(h.hook_event_name)) ev.git = await gitStatus(h.cwd);
  if (ev) await send(sid, Object.assign(base, ev));
}
