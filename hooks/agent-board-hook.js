#!/usr/bin/env node
// Claude Code-hook: leser hook-JSON fra stdin og skriver én statushendelse.
// Feiler aldri høylytt – agenten skal aldri stoppe på grunn av statusboardet.
'use strict';
const fs = require('fs');
const path = require('path');
const { append, rememberSession, forgetSession, projectName, oneLine } = require('../lib/common');

let buf = '';
setTimeout(() => process.exit(0), 3000).unref();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (buf += d));
process.stdin.on('end', () => {
  try {
    handle(JSON.parse(buf));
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

// Henter siste tekstsvar fra Claude i transkriptet (leser bare slutten av filen).
function lastAssistantText(p) {
  try {
    const st = fs.statSync(p);
    const len = Math.min(st.size, 512 * 1024);
    const fd = fs.openSync(p, 'r');
    const b = Buffer.alloc(len);
    fs.readSync(fd, b, 0, len, st.size - len);
    fs.closeSync(fd);
    const lines = b.toString('utf8').split('\n');
    for (let k = lines.length - 1; k >= 0; k--) {
      let o;
      try { o = JSON.parse(lines[k]); } catch { continue; }
      if (o.type !== 'assistant' || !o.message) continue;
      const c = o.message.content;
      const txt = Array.isArray(c) ? c.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : typeof c === 'string' ? c : '';
      if (txt.trim()) return txt.trim().slice(0, 1500);
    }
  } catch {}
  return undefined;
}

function handle(h) {
  const sid = h.session_id;
  if (!sid) return;
  const base = {
    source: 'claude-code',
    session_id: sid,
    cwd: h.cwd,
    project: projectName(h.cwd),
    transcript_path: h.transcript_path,
  };
  const sub = h.agent_type ? '[' + h.agent_type + '] ' : '';
  let ev = null;

  switch (h.hook_event_name) {
    case 'SessionStart':
      ev = { status: 'idle', step: 'Økt startet' + (h.source ? ' (' + h.source + ')' : '') };
      rememberSession(h.cwd, sid);
      break;
    case 'UserPromptSubmit':
      ev = { status: 'working', task: oneLine(h.prompt, 400), step: 'Tenker…', kind: 'prompt' };
      rememberSession(h.cwd, sid);
      break;
    case 'PreToolUse':
      ev = {
        status: h.tool_name === 'AskUserQuestion' || h.tool_name === 'ExitPlanMode' ? 'waiting' : 'working',
        step: sub + describeTool(h),
        kind: 'tool',
        tool: h.tool_name,
        file: sub ? undefined : editedFile(h),
      };
      if (h.tool_name === 'TodoWrite' && Array.isArray((h.tool_input || {}).todos)) {
        ev.todos = h.tool_input.todos.map((t) => ({ content: oneLine(t.content, 200), status: t.status }));
      }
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
      ev = { status: 'done', step: 'Ferdig – venter på neste instruks', last_message: lastAssistantText(h.transcript_path) };
      break;
    case 'SubagentStop':
      ev = { kind: 'note', step: 'Subagent ferdig' + (h.agent_type ? ': ' + h.agent_type : '') };
      break;
    case 'PreCompact':
      ev = { kind: 'note', step: 'Komprimerer kontekst' };
      break;
    case 'SessionEnd':
      ev = { status: 'ended', step: 'Økt avsluttet' };
      forgetSession(h.cwd, sid);
      break;
  }
  if (ev) append(sid, Object.assign(base, ev));
}
