'use strict';
// Starter serveren mot en midlertidig mappe og sjekker at en generell tillatelsesmelding beholder kommandoen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

test('venter på godkjenning viser kommandoen, ikke bare verktøyet', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-perm-'));
  const dir = path.join(home, 'agent-status');
  fs.mkdirSync(dir);
  const l = (o) => JSON.stringify(Object.assign({ source: 'claude-code', session_id: 's1', project: 'p' }, o));
  fs.writeFileSync(path.join(dir, 's1.jsonl'), [
    l({ status: 'working', step: 'Kjør testene', kind: 'tool', tool: 'Bash' }),
    l({ status: 'waiting', step: 'Claude needs your permission to use Bash', kind: 'permission' }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 's2.jsonl'), [
    l({ session_id: 's2', status: 'waiting', step: 'Spør deg: Hvilken branch?' }),
    l({ session_id: 's2', kind: 'note', step: 'Subagent ferdig' }),
    l({ session_id: 's2', status: 'waiting', step: 'Claude needs your permission to use Bash', kind: 'permission' }),
  ].join('\n') + '\n');
  const port = 4900 + Math.floor(Math.random() * 90);
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, HOME: home, AGENT_STATUS_DIR: dir, PORT: String(port) }, stdio: 'ignore' });
  try {
    let body;
    for (let i = 0; i < 40 && !body; i++) {
      await new Promise((r) => setTimeout(r, 100));
      body = await fetch(`http://localhost:${port}/api/state`).then((r) => r.json()).catch(() => null);
    }
    assert.ok(body, 'serveren svarte ikke');
    const a = body.agents.find((x) => x.id === 's1');
    assert.strictEqual(a.status, 'waiting');
    assert.strictEqual(a.step, 'Trenger godkjenning: Kjør testene');
    assert.strictEqual(body.agents.find((x) => x.id === 's2').step, 'Spør deg: Hvilken branch?');
  } finally { srv.kill(); }
});
