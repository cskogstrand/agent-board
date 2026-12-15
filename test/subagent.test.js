'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { subagentDesc } = require('../lib/common');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-sub-'));
  const tp = path.join(dir, 'sess.jsonl');
  const sd = path.join(dir, 'sess', 'subagents');
  fs.mkdirSync(sd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Finn hook-feltene' }));
  fs.writeFileSync(path.join(sd, 'agent-a2.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: 'Les package.json\nog svar kort' } }) + '\n');
  return { dir, tp };
}

test('subagentens beskrivelse fra meta-fila, ellers prompten', () => {
  const { tp } = setup();
  assert.strictEqual(subagentDesc(tp, 'a1'), 'Finn hook-feltene');
  assert.strictEqual(subagentDesc(tp, 'a2'), 'Les package.json og svar kort');
  assert.strictEqual(subagentDesc(tp, 'a3'), '');
  assert.strictEqual(subagentDesc(tp, '../x'), '');
});

test('hooken skriver sub.desc ved SubagentStart', () => {
  const { dir, tp } = setup();
  const out = path.join(dir, 'status');
  execFileSync(process.execPath, [path.join(__dirname, '..', 'hooks', 'agent-board-hook.js')], {
    input: JSON.stringify({ hook_event_name: 'SubagentStart', session_id: 'sess', cwd: dir, transcript_path: tp, agent_id: 'a1', agent_type: 'Explore' }),
    env: { ...process.env, AGENT_STATUS_DIR: out, AGENT_BOARD_URL: '', AGENT_BOARD_APP_SESSIONS: path.join(dir, 'none') },
  });
  const ev = JSON.parse(fs.readFileSync(path.join(out, 'sess.jsonl'), 'utf8').trim());
  assert.deepStrictEqual(ev.sub, { id: 'a1', type: 'Explore', desc: 'Finn hook-feltene' });
});
