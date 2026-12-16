'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, patch, isQuiet, DEFAULTS } = require('../lib/notify');

const at = (s) => Date.parse(s);
function setup(settings = {}) {
  const w = { now: at('2026-01-10T12:00:00Z'), idle: Infinity, locked: false, sent: [] };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-not-')), 's.json');
  w.file = file;
  w.n = create({ file, deliver: async (m) => { w.sent.push(m.title); }, presence: async () => ({ idle: w.idle, locked: w.locked }), clock: () => w.now });
  assert.ok(w.n.set({ tz: 'Europe/Oslo', ...settings }));
  w.add = (key, kind, o = {}) => w.n.add({ key, kind, at: w.now, took: 60e3, current: () => true, msg: { title: `${key}: ${kind}`, id: key }, ...o });
  return w;
}

test('stilletimer: over midnatt, samme dag, tidssone og lik fra/til', () => {
  const s = { ...DEFAULTS, quiet: true, tz: 'Europe/Oslo' };
  const q = (o, iso) => isQuiet({ ...s, ...o }, at(iso));
  assert.deepStrictEqual(['20:59', '21:00', '23:30', '05:59', '06:00'].map((h) => q({}, `2026-01-10T${h}:00Z`)), [false, true, true, true, false]); // UTC+1
  assert.deepStrictEqual(['07:59', '08:00', '10:59', '11:00'].map((h) => q({ from: '09:00', to: '12:00' }, `2026-01-10T${h}:00Z`)), [false, true, true, false]);
  assert.strictEqual(q({ from: '08:00', to: '08:00' }, '2026-01-10T07:00:00Z'), false);
  assert.strictEqual(q({ quiet: false }, '2026-01-10T23:00:00Z'), false);
});

test('innstillinger: ugyldige verdier avvises, ukjente felt ignoreres, lagres på disk', () => {
  for (const p of [{ need: 'ja' }, { from: '24:00' }, { to: '7:00' }, { tz: 'Mars/Base' }, { minDone: -1 }, { minDone: 1.5 }, { away: null }]) assert.strictEqual(patch(DEFAULTS, p), null, JSON.stringify(p));
  assert.deepStrictEqual(patch(DEFAULTS, { done: false, hack: 1 }), { ...DEFAULTS, done: false });
  const w = setup({ start: true });
  assert.strictEqual(create({ file: w.file }).get().start, true);
});

test('typer, undersesjoner og minste varighet', async () => {
  const w = setup({ error: false, subs: false, minDone: 5 });
  await w.add('a', 'error'); await w.add('b', 'start'); await w.add('c', 'done');
  await w.add('d', 'done', { took: 6 * 60e3, sub: true });
  assert.deepStrictEqual(w.sent, []);
  await w.add('e', 'done', { took: 6 * 60e3 }); await w.add('f', 'need', { sub: true });
  assert.deepStrictEqual(w.sent, ['e: done', 'f: need']);
});

test('ved Macen: venter til du har gått, og dropper det som er løst eller sett', async () => {
  const w = setup();
  w.idle = 5000;
  let open = true;
  await w.add('a', 'need'); await w.add('b', 'need', { current: () => open }); await w.add('c', 'done');
  w.now += 60e3; await w.n.flush();
  assert.deepStrictEqual(w.sent, []);
  open = false; w.now += 3 * 60e3; w.idle = 3 * 60e3; // brukte Macen etter at c ble ferdig
  await w.n.flush(); await w.n.flush();
  assert.deepStrictEqual(w.sent, ['a: need']);
});

test('ved Macen: blir noe ferdig rett etter at du gikk, kommer varselet', async () => {
  const w = setup();
  w.idle = 30e3; await w.add('a', 'done');
  w.now += 2 * 60e3; w.idle += 2 * 60e3; await w.n.flush();
  assert.deepStrictEqual(w.sent, ['a: done']);
});

test('låst skjerm og avslått demping varsler med en gang', async () => {
  const w = setup();
  w.idle = 1000; w.locked = true; await w.add('a', 'done');
  w.locked = false; w.n.set({ away: false }); await w.add('b', 'done');
  assert.deepStrictEqual(w.sent, ['a: done', 'b: done']);
});

test('etter stilletimene kommer ett samlet varsel', async () => {
  const w = setup({ quiet: true });
  w.now = at('2026-01-10T23:00:00Z');
  await w.add('a', 'done'); await w.add('b', 'need'); await w.add('c', 'need');
  await w.n.flush();
  assert.deepStrictEqual(w.sent, []);
  w.now = at('2026-01-11T06:00:00Z'); await w.n.flush();
  assert.deepStrictEqual(w.sent, ['2 trenger deg, 1 ferdig']);
});
