// lib/peer-status.js — is an agent-chat session still open? Asks agent-chat's
// own read-only CLI (about 100 ms). A lookup that fails means "don't know",
// which is not the same as "nobody is open": then nobody is called gone, and
// openPeersIn says it got no answer. Why (2026-12-26): a tab that waited on an
// open session was marked "nothing can wake it" after two hours.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const MAX_NAMES = 5;
// Chat names look like names: a capital, a hyphen, a digit, or in backticks.
// Plain lowercase words ("the review") are not looked up.
const NAME = /`([\w-]+)`|\b([A-Za-z][\w-]*\w)/g;

/** Path of its CLI, or '' on a machine without agent-chat. */
function chatCli() {
  const root = process.env.AGENT_CHAT_STATE_ROOT || path.join(os.homedir(), '.local', 'state', 'agent-chat');
  const release = path.join(root, 'release-root');
  if (!fs.existsSync(path.join(release, 'current.json'))) return '';
  const id = JSON.parse(fs.readFileSync(path.join(release, 'current.json'), 'utf8')).current.id;
  return path.join(release, 'releases', id, 'chat-cli.mjs');
}

// In the extension, execPath is VS Code's own binary: it needs ELECTRON_RUN_AS_NODE.
async function ask(name) {
  const cli = chatCli();
  if (!cli) return '[]';
  const args = [cli, 'owner', name, '--json'];
  const opts = { timeout: 3000, windowsHide: true, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } };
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

/** The open sessions a "waiting on ..." text names, on this machine or another:
 *  { open, answered }, answered false when a lookup failed. */
async function openPeersIn(text, run = ask) {
  const names = new Set();
  for (const [, quoted, word] of String(text || '').matchAll(NAME)) {
    if (quoted || /[A-Z\d-]/.test(word)) names.add(quoted || word);
  }
  const open = [];
  let answered = true;
  for (const name of [...names].slice(0, MAX_NAMES)) {
    const rows = await holders(name, run);
    if (!rows) answered = false;
    else if (rows.some(r => r.status !== 'closed')) open.push(name);
  }
  return { open, answered };
}

module.exports = { allGone, openPeersIn };
