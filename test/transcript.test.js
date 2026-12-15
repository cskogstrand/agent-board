'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readTranscript } = require('../lib/common');

test('henter siste samtalenavn og siste tekstsvar fra transkriptet', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-tr-')), 't.jsonl');
  const l = (o) => JSON.stringify(o);
  fs.writeFileSync(f, [
    l({ type: 'custom-title', customTitle: 'Gammelt navn' }),
    l({ type: 'assistant', message: { content: [{ type: 'text', text: 'Første svar' }] } }),
    l({ type: 'custom-title', customTitle: 'Nytt navn' }),
    l({ type: 'assistant', message: { content: [{ type: 'text', text: 'Siste svar' }] } }),
    l({ type: 'assistant', message: { content: [{ type: 'tool_use' }] } }),
    'ødelagt linje',
  ].join('\n'));
  assert.deepStrictEqual(readTranscript(f), { title: 'Nytt navn', text: 'Siste svar' });
  assert.deepStrictEqual(readTranscript(path.join(os.tmpdir(), 'finnes-ikke.jsonl')), {});
});

test('henter spørsmål fra wrap_up i siste tur, ikke fra tidligere turer', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-tr-')), 't.jsonl');
  const l = (o) => JSON.stringify(o);
  const wrap = (ask) => l({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', ask } }] } });
  const lines = [
    wrap('Gammelt spørsmål?'),
    l({ type: 'user', message: { content: 'Ny oppgave' } }),
    l({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
  ];
  fs.writeFileSync(f, lines.join('\n'));
  assert.strictEqual(readTranscript(f).ask, undefined);
  fs.writeFileSync(f, [...lines, wrap('Hvilket scope?'), l({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    l({ type: 'assistant', message: { content: [{ type: 'text', text: 'Svar' }] } })].join('\n'));
  assert.deepStrictEqual(readTranscript(f), { ask: 'Hvilket scope?', text: 'Svar' });
});

test('kjenner igjen systemmeldinger som ikke er brukerens prompt', () => {
  const { systemPrompt } = require('../lib/common');
  assert.strictEqual(systemPrompt('Fiks testene'), null);
  assert.strictEqual(systemPrompt('Lag en <div> rundt lista'), null);
  assert.strictEqual(systemPrompt('<task-notification> <task-id>x</task-id> <summary>Agent "A" finished</summary></task-notification>'), 'Bakgrunnsjobb: Agent "A" finished');
  assert.strictEqual(systemPrompt('<cross-session-message from="x">hei</cross-session-message>'), 'Melding fra en annen økt');
  assert.strictEqual(systemPrompt('<system-reminder>x</system-reminder>'), 'Systemmelding');
});
