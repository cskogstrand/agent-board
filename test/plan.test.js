'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { planEvent, applyPlan } = require('../lib/plan');
const { parseEvents } = require('../lib/ingest');
const UP = 'mcp__ccd_turn__update_plan';
const st = (l) => l.map((t) => t.status[0]).join('');

test('planen følger update_plan steg for steg', () => {
  let l = planEvent(UP, { items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }, { content: 'c' }, null] }).todos;
  assert.strictEqual(st(l), 'ipp');
  const run = (tool, input) => (l = applyPlan(l, planEvent(tool, input).plan));
  assert.strictEqual(st(run(UP, { advance: true })), 'cip');
  assert.strictEqual(st(run(UP, { start: 3 })), 'cpi');
  assert.strictEqual(st(run(UP, { done: [2], start: 99 })), 'cci');
  assert.strictEqual(st(run(UP, { advance: true })), 'ccc');
  assert.strictEqual(st(applyPlan([{ content: 'x', status: 'pending' }], planEvent('mcp__ccd_turn__wrap_up', {}).plan)), 'c');
  assert.deepStrictEqual(applyPlan([], { advance: true }), []);
});

test('andre verktøy og tomme kall gir ingen plan', () => {
  assert.strictEqual(planEvent('Bash', { items: [] }), null);
  assert.strictEqual(planEvent(UP, {}), null);
  assert.strictEqual(planEvent('TodoWrite', { todos: [{ content: 'a', status: 'completed' }] }).todos.length, 1);
});

test('planendringer slipper gjennom mottaket, ugyldige avvises', () => {
  const p = (plan) => parseEvents(JSON.stringify({ session_id: 's', plan }));
  assert.deepStrictEqual(p({ done: [1], start: 2 }).events[0].plan, { done: [1], start: 2 });
  assert.ok(p({ done: ['x'] }).error); assert.ok(p({ annet: 1 }).error);
});
