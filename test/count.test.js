'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { needCount } = require('../lib/count');

const now = Date.now(), ago = (min) => new Date(now - min * 60e3).toISOString();
const a = (id, status, o = {}) => ({ id, session_id: id, source: 'claude-code', status, updated: ago(1), started: ago(60), ...o });
const shelf = { archived: {}, kept: {} };
const cases = [
  ['venter og feilet teller, resten ikke', [a('1', 'waiting'), a('2', 'error'), a('3', 'working'), a('4', 'done'), a('5', 'blocked')], shelf, 3],
  ['en tråd teller én gang', [a('p', 'waiting'), a('k', 'waiting', { parent: 'p' }), a('kk', 'error', { parent: 'k' })], shelf, 1],
  ['undersesjon under arkivert forelder teller selv', [a('p', 'done'), a('k', 'waiting', { parent: 'p' })], { archived: { p: ago(0) }, kept: {} }, 1],
  ['arkivert teller ikke, men ny aktivitet henter den fram', [a('1', 'waiting'), a('2', 'waiting')], { archived: { 1: ago(0), 2: ago(5) }, kept: {} }, 1],
  ['gamle og avsluttede teller ikke', [a('1', 'waiting', { updated: ago(13 * 60) }), a('2', 'ended')], shelf, 0],
  ['feilet script teller på agenten, ikke mens den jobber', [a('1', 'done'), a('s', 'error', { source: 'script', parent: '1' }), a('2', 'working'), a('t', 'error', { source: 'ci', parent: '2' })], shelf, 1],
  ['subagent i gang betyr at den jobber', [a('1', 'done', { subagents: [{ status: 'working', updated: ago(1) }] }), a('s', 'error', { source: 'ci', parent: '1' })], shelf, 0],
  ['ingen agenter', [], shelf, 0],
];

// Siden har sin egen utgave av reglene. Kjør begge på de samme tilfellene, så de ikke glir fra hverandre.
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const part = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i > 0 && j > i, from); return html.slice(i, j); };
const page = new vm.Script(`const S = { agents: new Map(list.map(a => [a.id, a])), shelf }, HIST_H = ${/const HIST_H = (\d+)/.exec(html)[1]}, t = x => Date.parse(x) || 0;
  ${part('const childOf =', 'function line(a, v)')}
  [...S.agents.values()].filter(a => !hasParent(a) && !nested(a) && !isHidden(a)).map(gview).filter(v => v==='need' || v==='error').length`);

for (const [name, list, sh, want] of cases) test('badge: ' + name, () => {
  assert.strictEqual(needCount(new Map(list.map((x) => [x.id, x])), sh, now), want, 'server');
  assert.strictEqual(page.runInNewContext({ list, shelf: sh }), want, 'siden');
});
