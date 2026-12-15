// Fremdriften til en samtale er oppgavelista agenten selv holder: antall gjorte steg av alle.
// Den er ekte, i motsetning til en prosent agenten måtte gjettet.
'use strict';
const STATUSES = ['pending', 'in_progress', 'completed'];

// Verktøykall -> felter på hendelsen, eller null. Claude-appen sender hele lista først og så bare endringer;
// hooken husker ingenting mellom kall, så serveren bruker endringene på lista den har.
// shortcut: TaskCreate/TaskUpdate (nyere CLI) leses ikke, legg til når økter i terminalen skal vise fremdrift.
function planEvent(tool, input) {
  const i = input || {};
  const list = tool === 'TodoWrite' ? i.todos : tool === 'mcp__ccd_turn__update_plan' ? i.items : null;
  if (Array.isArray(list)) {
    return { todos: list.slice(0, 200).filter((t) => t && t.content).map((t) => ({
      content: String(t.content).replace(/\s+/g, ' ').trim().slice(0, 200), status: STATUSES.includes(t.status) ? t.status : 'pending' })) };
  }
  if (tool === 'mcp__ccd_turn__wrap_up') return { plan: { finish: true } };
  if (tool !== 'mcp__ccd_turn__update_plan') return null;
  if (i.advance === true) return { plan: { advance: true } };
  const plan = {};
  if (Array.isArray(i.done)) plan.done = i.done.filter(Number.isInteger).slice(0, 200);
  if (Number.isInteger(i.start)) plan.start = i.start;
  return Object.keys(plan).length ? { plan } : null;
}

// Stegnumrene er 1-baserte, som i verktøyet.
function applyPlan(todos, p) {
  if (p.finish) return todos.map((t) => ({ ...t, status: 'completed' }));
  let out = todos.map((t, n) => ((p.done || []).includes(n + 1) || (p.advance && t.status === 'in_progress') ? { ...t, status: 'completed' } : t));
  const next = p.advance ? out.findIndex((t) => t.status === 'pending') : Number.isInteger(p.start) ? p.start - 1 : -1;
  if (out[next]) out = out.map((t, n) => (n === next ? { ...t, status: 'in_progress' } : t.status === 'in_progress' ? { ...t, status: 'pending' } : t));
  return out;
}

module.exports = { planEvent, applyPlan };
