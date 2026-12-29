// lib/peer-status.js — is an agent-chat session still open? Asks agent-chat's
// own read-only CLI (about 100 ms). A lookup that fails means "don't know",
// which is not the same as "nobody is open": then nobody is called gone, and
// openPeersIn says it got no answer. Why (2026-12-26): a tab that waited on an
// open session was marked "nothing can wake it" after two hours.
//
// A tab without a chat name is found by its title in quotes ("the "Build lead"
// tab"). Why (2026-12-28): two more of those marks, for a tab that was open.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const MAX_NAMES = 5;
// Chat names look like names: a capital, a hyphen, a digit, or in backticks.
// Plain lowercase words ("the review") are not looked up.
const NAME = /`([\w-]+)`|\b([A-Za-z][\w-]*\w)/g;
const QUOTED = /"([^"]+)"|\u201c([^\u201d]+)\u201d/g;

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Every Claude config dir on this machine. */
function configDirs() {
  const home = os.homedir();
  let dirs = [];
  try { dirs = fs.readdirSync(home).filter(n => /^\.claude(-|$)/.test(n)).map(n => path.join(home, n)); } catch (_) {}
  if (process.env.CLAUDE_CONFIG_DIR) dirs.push(process.env.CLAUDE_CONFIG_DIR);
  return dirs;
}

/** The titles of the Claude Code sessions open on this machine. */
function openTitles() {
  const titles = [];
  for (const dir of configDirs()) {
    let files;
    try { files = fs.readdirSync(path.join(dir, 'sessions')); } catch (_) { continue; }
    for (const f of files) {
      if (path.extname(f) !== '.json') continue;
      try {
        const { pid, name } = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', f), 'utf8'));
        if (name && alive(pid)) titles.push(name);
      } catch (_) {}
    }
  }
  return titles;
}

/** AGENT_CHAT_STATE_ROOT from the settings Claude starts with. Its hooks inherit it,
 *  the extension's own process doesn't. */
function stateRootInSettings() {
  for (const dir of configDirs()) {
    try {
      const { AGENT_CHAT_STATE_ROOT: root } = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).env;
      if (root) return root;
    } catch (_) {}
  }
  return '';
}

/** Where agent-chat keeps its state and its program. On Windows the program is always
 *  under %LOCALAPPDATA%, also when the state is on another drive. Why (2026-12-29): it was
 *  looked for in the state folder, so on the PC every open session counted as closed. */
function chatPaths(windows = process.platform === 'win32') {
  const home = os.homedir();
  const state = process.env.AGENT_CHAT_STATE_ROOT || stateRootInSettings() || path.join(home, '.local', 'state', 'agent-chat');
  const program = windows ? path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agent-chat') : state;
  return { state, release: path.join(program, 'release-root') };
}

// In the extension, execPath is VS Code's own binary: it needs ELECTRON_RUN_AS_NODE.
async function ask(name) {
  const { state, release } = chatPaths();
  // No program: a machine without agent-chat, or one where it isn't found. The second is no answer.
  if (!fs.existsSync(path.join(release, 'current.json'))) return fs.existsSync(state) ? '' : '[]';
  const { id } = JSON.parse(fs.readFileSync(path.join(release, 'current.json'), 'utf8')).current;
  const args = [path.join(release, 'releases', id, 'chat-cli.mjs'), 'owner', name, '--json'];
  const opts = { timeout: 3000, windowsHide: true, encoding: 'utf8', env: { ...process.env, AGENT_CHAT_STATE_ROOT: state, ELECTRON_RUN_AS_NODE: '1' } };
  return new Promise((resolve) => execFile(process.execPath, args, opts, (err, stdout) => resolve(err ? '' : stdout)));
}

/** Who holds the name, or null when agent-chat didn't answer. */
async function holders(name, run) {
  try {
    const rows = JSON.parse(await run(name));
    return Array.isArray(rows) ? rows.filter(Boolean) : null;
  } catch (_) {
    return null;
  }
}

/** True only when agent-chat knows the name and every holder of it closed. */
async function peerGone(name, run = ask) {
  const rows = (await holders(name, run)) || [];
  return rows.length > 0 && rows.every(r => r.status === 'closed');
}

/** True when all of them are gone. One lookup at a time, up to the first that isn't:
 *  a mail list can hold 15 names, and the Mac is often busy. */
async function allGone(names, run = ask) {
  for (const name of new Set(names)) if (!(await peerGone(name, run))) return false;
  return true;
}

/** The open sessions a "waiting on ..." text names, by chat name (on this machine or
 *  another) or by tab title: { open, answered }, answered false when a lookup failed. */
async function openPeersIn(text, run = ask) {
  const names = new Set();
  for (const [, quoted, word] of String(text || '').matchAll(NAME)) {
    if (quoted || /[A-Z\d-]/.test(word)) names.add(quoted || word);
  }
  const quotes = [...String(text || '').matchAll(QUOTED)].map(m => (m[1] || m[2]).trim().toLowerCase());
  const open = quotes.length > 0 ? [...new Set(openTitles())].filter(t => quotes.includes(t.trim().toLowerCase())) : [];
  let answered = true;
  for (const name of [...names].slice(0, MAX_NAMES)) {
    const rows = await holders(name, run);
    if (!rows) answered = false;
    else if (rows.some(r => r.status !== 'closed')) open.push(name);
  }
  return { open, answered };
}

module.exports = { allGone, chatPaths, openPeersIn, alive };
