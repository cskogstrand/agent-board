// Versjon og oppdatering fra git: sammenligner versjonen i package.json lokalt med den på origin.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;

function git(args, cwd = ROOT) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 60000 }, (e, out, err) => resolve({ ok: !e, out: String(out || '').trim(), err: String(err || (e && e.message) || '').trim() }));
  });
}

// 1.10.0 > 1.9.0; ignorerer alt etter et eventuelt bindestrek.
function newer(a, b) {
  const p = (v) => String(v).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

function create(root = ROOT, version = VERSION, enabled = true) {
  const s = { version, latest: null, checked: null, error: null, canUpdate: enabled && fs.existsSync(path.join(root, '.git')) };

  async function branch() {
    const b = await git(['rev-parse', '--abbrev-ref', 'HEAD'], root);
    return b.ok && b.out !== 'HEAD' ? b.out : null;
  }

  async function check() {
    if (!s.canUpdate) return s;
    const b = await branch();
    const f = b && (await git(['fetch', '--quiet', 'origin', b], root));
    const p = f && f.ok && (await git(['show', `origin/${b}:package.json`], root));
    s.checked = new Date().toISOString();
    try {
      if (!p || !p.ok) throw new Error((f && f.err) || (p && p.err) || 'Fant ingen branch å sjekke');
      s.latest = JSON.parse(p.out).version; s.error = null;
    } catch (e) { s.error = e.message; }
    return s;
  }

  // Bare spoling fremover, og bare med rent arbeidstre: lokale endringer blir aldri overskrevet.
  async function update() {
    if (!s.canUpdate) throw new Error('Ikke installert fra git');
    const b = await branch();
    if (!b) throw new Error('Ikke på en branch');
    const st = await git(['status', '--porcelain', '--untracked-files=no'], root);
    if (!st.ok) throw new Error(st.err);
    if (st.out) throw new Error('Det finnes lokale endringer i agent-board-mappen');
    const r = await git(['pull', '--ff-only', '--quiet', 'origin', b], root);
    if (!r.ok) throw new Error('git pull feilet: ' + r.err.split('\n').pop());
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return pkg.version;
  }

  return { state: () => ({ ...s, available: !!s.latest && newer(s.latest, s.version) }), check, update };
}

module.exports = { VERSION, newer, create };
