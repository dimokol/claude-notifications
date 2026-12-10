// lib/peer-status.js — is the agent-chat peer a session waits on gone? Asks
// agent-chat's own read-only CLI (about 30 ms). Anything missing or failing
// means "not known to be gone", so the tab keeps waiting.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function chatCli() {
  const root = process.env.AGENT_CHAT_STATE_ROOT || path.join(os.homedir(), '.local', 'state', 'agent-chat');
  const release = path.join(root, 'release-root');
  const id = JSON.parse(fs.readFileSync(path.join(release, 'current.json'), 'utf8')).current.id;
  return path.join(release, 'releases', id, 'chat-cli.mjs');
}

/** True only when agent-chat knows the name and every holder of it closed. */
function peerGone(name, run = (n) => execFileSync(process.execPath, [chatCli(), 'owner', n, '--json'], { timeout: 3000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) {
  try {
    const rows = JSON.parse(run(name));
    return Array.isArray(rows) && rows.length > 0 && rows.every(r => r && r.status === 'closed');
  } catch (_) {
    return false;
  }
}

module.exports = { peerGone };
