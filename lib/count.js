// Hvor mange tråder som trenger deg: tallet på app-ikonet når appen er lukket.
// Samme regler som view(), isHidden() og nested() i public/index.html (overskriften og badgen der). Endres de, endre her.
'use strict';
const OLD_MS = 12 * 3600e3;
const ms = (x) => Date.parse(x) || 0;

function needCount(agents, shelf, now = Date.now()) {
  const list = [...agents.values()];
  const isCC = (a) => a.source === 'claude-code';
  const kids = (a) => list.filter((k) => !isCC(k) && k.parent && (k.parent === a.id || k.parent === a.session_id));
  const ended = (a) => a.status === 'ended' || now - ms(a.updated) > OLD_MS;
  const since = (m, a, last) => !!m[a.id] && ms(m[a.id]) >= last;
  const hidden = (a) => since(shelf.archived, a, Math.max(ms(a.updated), ...kids(a).map((k) => ms(k.updated))))
    || (ended(a) && !since(shelf.kept, a, ms(a.updated)));
  const needs = (a) => {
    if (ended(a)) return false;
    if (['waiting', 'blocked', 'error'].includes(a.status)) return true;
    if (a.status === 'working' || (a.subagents || []).some((s) => s.status === 'working' && now - ms(s.updated) < 10 * 60e3)) return false;
    return kids(a).some((k) => k.status === 'error' && ms(k.updated) >= ms(a.taskStarted || a.started)); // noe den kjørte, feilet
  };
  // En undersesjon teller i tråden til forelderen så lenge den er synlig.
  const root = (a) => {
    for (let i = 0, p; i < 10 && isCC(a) && a.parent && (p = agents.get(a.parent)) && p !== a && !hidden(p); i++) a = p;
    return a;
  };
  const roots = list.filter((a) => (isCC(a) || !agents.has(a.parent)) && needs(a) && !hidden(a)).map((a) => root(a).id);
  return new Set(roots).size;
}

module.exports = { needCount };
