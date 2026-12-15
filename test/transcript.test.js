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
