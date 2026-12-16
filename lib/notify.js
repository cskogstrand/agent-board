// Når skal et varsel sendes, vente eller droppes? Innstillingene gjelder alle enheter og ligger i .settings.json.
'use strict';
const fs = require('fs');
const { execFile } = require('child_process');

const DEFAULTS = { need: true, error: true, done: true, start: false, subs: true, minDone: 0, away: true, quiet: false, from: '22:00', to: '07:00', tz: '' };
const AT_MAC_MS = 2 * 60e3; // tastatur eller mus brukt siste to minutter

const validTz = (z) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const VALID = {
  minDone: (v) => Number.isInteger(v) && v >= 0 && v <= 1440,
  from: isTime, to: isTime,
  tz: (v) => typeof v === 'string' && (v === '' || validTz(v)),
};
// Tar bare med kjente felt. null hvis noe er ugyldig.
function patch(cur, p) {
  const out = { ...cur };
  for (const k of Object.keys(DEFAULTS)) {
    if (!p || p[k] === undefined) continue;
    if (!(VALID[k] || ((v) => typeof v === 'boolean'))(p[k])) return null;
    out[k] = p[k];
  }
  return out;
}

// Klokka hos deg, ikke på serveren: en container går gjerne i UTC. Likt fra og til betyr aldri stille.
function isQuiet(s, now) {
  if (!s.quiet) return false;
  const hm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: s.tz || undefined }).format(now);
  return s.from <= s.to ? hm >= s.from && hm < s.to : hm >= s.from || hm < s.to;
}

// Millisekunder siden noen brukte Macen, og om skjermen er låst. Feiler det, regnes du som borte: heller ett varsel for mye.
const ioreg = (args) => new Promise((r) => execFile('ioreg', args, { timeout: 3000, maxBuffer: 8e6 }, (e, out) => r(e ? '' : out)));
async function macPresence() {
  const [hid, root] = await Promise.all([ioreg(['-r', '-d', '4', '-c', 'IOHIDSystem', '-k', 'HIDIdleTime']), ioreg(['-n', 'Root', '-d', '1'])]);
  const m = /"HIDIdleTime" = (\d+)/.exec(hid);
  return { idle: m ? Number(m[1]) / 1e6 : Infinity, locked: /"IOConsoleLocked" = Yes/.test(root) };
}

// deliver(msg) sender. presence er null når boardet ikke kjører på Macen din.
function create({ file, deliver, presence, clock = Date.now }) {
  let settings = { ...DEFAULTS };
  try { settings = patch(settings, JSON.parse(fs.readFileSync(file, 'utf8'))) || settings; } catch {}
  const held = new Map(); // shortcut: bare i minnet, så en omstart glemmer varsler som venter. Lagre dem hvis det blir et problem.

  // Er du ved Macen eller er det stille, skal varselet vente. used = sist du brukte Macen.
  async function now() {
    const ts = clock();
    const p = settings.away && presence ? await presence() : { idle: Infinity };
    return { wait: isQuiet(settings, ts) || (p.idle < AT_MAC_MS && !p.locked), used: ts - p.idle };
  }
  // n = { key, kind, at, sub, took, msg, current() }. current: gjelder varselet fortsatt?
  async function add(n) {
    if (!settings[n.kind]) return;
    if (n.sub && !settings.subs && (n.kind === 'done' || n.kind === 'start')) return;
    if (n.kind === 'done' && n.took < settings.minDone * 60e3) return;
    held.delete(n.key);
    if ((await now()).wait) held.set(n.key, n); else await deliver(n.msg);
  }
  async function flush() {
    if (!held.size) return;
    const { wait, used } = await now();
    if (wait) return;
    const all = [...held.values()];
    held.clear();
    // Ferdig og startet er gammelt nytt hvis du har brukt Macen etterpå. Det som venter på deg, er det ikke.
    const ready = all.filter((n) => settings[n.kind] && n.current() && (n.kind === 'need' || n.kind === 'error' || used < n.at));
    if (ready.length < 2) return ready.length ? deliver(ready[0].msg) : undefined;
    const part = (kind, text) => { const c = ready.filter((n) => n.kind === kind).length; return c ? `${c} ${text}` : ''; };
    const first = ['need', 'error', 'done', 'start'].map((k) => ready.find((n) => n.kind === k)).find(Boolean);
    return deliver({
      title: [part('need', 'trenger deg'), part('error', 'feilet'), part('done', 'ferdig'), part('start', 'startet')].filter(Boolean).join(', '),
      body: [...new Set(ready.map((n) => n.msg.title.replace(/: [^:]*$/, '')))].join(', ').slice(0, 160), id: first.msg.id, tag: 'samlet',
    });
  }
  function set(p) {
    const next = patch(settings, p);
    if (!next) return false;
    fs.writeFileSync(file, JSON.stringify(next));
    settings = next;
    return true;
  }
  return { add, flush, set, get: () => settings, canAway: !!presence };
}

module.exports = { create, patch, isQuiet, macPresence, DEFAULTS };
