// Autostart på macOS: launchd starter serveren ved innlogging og igjen hvis den stopper.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LABEL = 'no.agent-board';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', LABEL + '.plist');
const ENV_KEYS = ['PATH', 'PORT', 'AGENT_STATUS_DIR', 'AGENT_BOARD_INGEST_TOKEN'];

const supported = process.platform === 'darwin';
// launchd setter XPC_SERVICE_NAME til etiketten i prosessen den starter.
const managed = supported && process.env.XPC_SERVICE_NAME === LABEL;

const target = () => `gui/${process.getuid()}/${LABEL}`;
const ctl = (...a) => spawnSync('launchctl', a, { encoding: 'utf8' });
const loaded = () => ctl('print', target()).status === 0;

// process.execPath peker inn i Cellar/<versjon>, som forsvinner ved «brew upgrade». Bruk lenken i PATH når den er samme node.
function nodePath(envPath = process.env.PATH || '', exec = process.execPath) {
  for (const dir of envPath.split(':')) {
    const p = path.join(dir, 'node');
    try { if (path.isAbsolute(p) && fs.realpathSync(p) === fs.realpathSync(exec)) return p; } catch {}
  }
  return exec;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plist({ node, script, log, env }) {
  const str = (s) => `<string>${esc(s)}</string>`;
  const vars = ENV_KEYS.filter((k) => env[k]).map((k) => `    <key>${k}</key>${str(env[k])}`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key><array>${str(node)}${str(script)}</array>
  <key>EnvironmentVariables</key><dict>
${vars}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key>${str(log)}
  <key>StandardErrorPath</key>${str(log)}
</dict>
</plist>
`;
}

// Gir null når det gikk bra, ellers feilmeldingen fra launchctl.
function start(script, log) {
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.rmSync(PLIST, { force: true }); // mode under gjelder bare nye filer, og fila kan inneholde en nøkkel
  fs.writeFileSync(PLIST, plist({ node: nodePath(), script, log, env: process.env }), { mode: 0o600 });
  const r = ctl('bootstrap', `gui/${process.getuid()}`, PLIST);
  return r.status === 0 ? null : (r.stderr || r.stdout || String(r.error || 'ukjent feil')).trim();
}

// Stopper serveren og fjerner autostarten. Gir true hvis launchd kjørte den.
async function stop() {
  const was = loaded();
  if (was) {
    ctl('bootout', target());
    for (let i = 0; i < 40 && loaded(); i++) await new Promise((r) => setTimeout(r, 150)); // bootout kan svare før den er ferdig
  }
  fs.rmSync(PLIST, { force: true });
  return was;
}

module.exports = { supported, managed, loaded, start, stop, plist, nodePath };
