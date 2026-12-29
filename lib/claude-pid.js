// lib/claude-pid.js — which process in the hook's ancestor chain is Claude.
// Terminal Resume and the status line join on it to read the live marker.

const fs = require('fs');
const path = require('path');

const isClaude = (name) => /(^|[/\\])claude(\.exe)?$/i.test(name || '');

/**
 * The one whose marker (<configDir>/sessions/<pid>.json) carries this session, else
 * the nearest one named claude, else the nearest with any readable marker, else 0.
 *
 * A marker alone proves nothing: a session that dies leaves its own behind, and the
 * system gives the number to another process. Why (2026-12-29, Windows): the shell that
 * ran the hook had the number of a session dead for five days, was taken for Claude, and
 * the status line said "needs you" while the tab was waiting.
 */
function findClaudePid(chain, configDir, sessionId) {
  const marked = chain.map(({ pid }) => {
    try { return { pid, marker: JSON.parse(fs.readFileSync(path.join(configDir, 'sessions', `${pid}.json`), 'utf8')) }; } catch (_) { return null; }
  }).filter(Boolean);
  const node = marked.find(({ marker }) => marker.sessionId === sessionId) || chain.find(({ name }) => isClaude(name)) || marked[0];
  return node ? node.pid : 0;
}

module.exports = { findClaudePid };
