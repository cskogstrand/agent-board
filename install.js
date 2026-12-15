#!/usr/bin/env node
// Legger statusboard-hooks inn i ~/.claude/settings.json (tar backup først).
//   node install.js            installer
//   node install.js --remove   fjern igjen
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const HOOK = path.join(__dirname, 'hooks', 'agent-board-hook.js');
const CMD = `node ${JSON.stringify(HOOK)}`;
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact', 'SessionEnd'];
const WITH_MATCHER = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
const remove = process.argv.includes('--remove');

let s = {};
if (fs.existsSync(SETTINGS)) {
  s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  const bak = SETTINGS + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
  fs.copyFileSync(SETTINGS, bak);
  console.log('Backup:', bak);
} else fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });

s.hooks = s.hooks || {};
// Våre hooks: det nye, unike filnavnet – pluss det gamle navnet fra første versjon (agent-board/hooks/claude-hook.js),
// så en oppgradering rydder bort de gamle oppføringene.
const ours = (h) =>
  h && typeof h.command === 'string' &&
  (h.command.includes('agent-board-hook.js') || /agent-board[^"']*\/hooks\/claude-hook\.js/.test(h.command));

for (const ev of EVENTS) {
  const groups = (s.hooks[ev] = s.hooks[ev] || []);
  for (const g of groups) g.hooks = (g.hooks || []).filter((h) => !ours(h));
  s.hooks[ev] = groups.filter((g) => g.hooks.length);
  if (!remove) {
    const g = { hooks: [{ type: 'command', command: CMD, timeout: 5 }] };
    if (WITH_MATCHER.has(ev)) g.matcher = '*';
    s.hooks[ev].push(g);
  }
  if (!s.hooks[ev].length) delete s.hooks[ev];
}

fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n');
console.log(remove ? 'Hooks fjernet.' : `Hooks lagt inn for ${EVENTS.length} hendelser. Nye Claude Code-økter rapporterer nå til statusboardet.`);
