// Validering av hendelser som kommer over HTTP (POST /api/events). Avsenderen er en annen maskin,
// så bare kjente felter med riktig type slipper gjennom til statusmappen.
'use strict';
const MAX_BODY = 256 * 1024;
const MAX_EVENTS = 100;

const str = (max) => (v) => typeof v === 'string' && v.length <= max;
const oneOf = (...xs) => (v) => xs.includes(v);
const count = (v) => Number.isInteger(v) && v >= 0;
const bool = (v) => typeof v === 'boolean';
const id = (v) => typeof v === 'string' && /^[^.\s\x00-\x1f][^\x00-\x1f]{0,119}$/.test(v);
const isUrl = (v) => str(2000)(v) && /^https?:\/\//i.test(v); // blir en lenke på siden: aldri javascript:
const obj = (fields, required = []) => (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  && required.every((k) => v[k] != null) && Object.keys(v).every((k) => Object.hasOwn(fields, k) && (v[k] == null || fields[k](v[k])));
const todo = obj({ content: str(500), status: oneOf('pending', 'in_progress', 'completed') }, ['content', 'status']);

// Feltene hooken og agent-status skriver. transcript_path er utelatt: fila finnes bare på maskinen som sender.
const FIELDS = {
  ts: (v) => str(40)(v) && !Number.isNaN(Date.parse(v)),
  agent_id: id, session_id: id, parent: id,
  source: (v) => str(40)(v) && /^[\w-]+$/.test(v),
  status: oneOf('working', 'waiting', 'blocked', 'done', 'error', 'idle', 'ended'),
  kind: str(40), tool: str(200), name: str(200), title: str(200), project: str(200),
  cwd: str(4096), file: str(4096), url: isUrl,
  task: str(2000), step: str(5000), detail: str(8000), last_message: str(8000),
  todos: (v) => Array.isArray(v) && v.length <= 200 && v.every(todo),
  plan: obj({ advance: bool, finish: bool, start: count, done: (v) => Array.isArray(v) && v.length <= 200 && v.every(count) }),
  sub: obj({ id, type: str(200), desc: str(500) }, ['id']),
  sub_done: bool,
  git: obj({ branch: str(500), upstream: bool, ahead: count, behind: count, dirty: count }, ['branch']),
  exit_code: Number.isInteger,
};

// Returnerer { events, ignored } eller { error }. Alt eller ingenting, så en avsender trygt kan prøve på nytt.
// Ukjente felter på øverste nivå hoppes over (og meldes tilbake), så en nyere hook virker mot en eldre server.
function parseEvents(text) {
  let list;
  try { list = JSON.parse(text); } catch { return { error: 'Ugyldig JSON' }; }
  if (!Array.isArray(list)) list = [list];
  if (!list.length || list.length > MAX_EVENTS) return { error: `Send mellom 1 og ${MAX_EVENTS} hendelser` };
  const events = [], ignored = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'En hendelse må være et objekt' };
    const ev = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v === null) continue;
      if (!Object.hasOwn(FIELDS, k)) ignored.add(k.slice(0, 40));
      else if (!FIELDS[k](v)) return { error: `Ugyldig eller for langt felt: ${k}` };
      else ev[k] = v;
    }
    if (!ev.agent_id && !ev.session_id) return { error: 'Mangler agent_id eller session_id' };
    if (ev.ts) ev.ts = new Date(ev.ts).toISOString();
    events.push(ev);
  }
  return { events, ignored: [...ignored].slice(0, 20) };
}

module.exports = { MAX_BODY, parseEvents };
