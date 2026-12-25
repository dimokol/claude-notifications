// lib/handoff.js — did this session hand its work to a fresh one?
//
// The handoff tool writes ~/.claude-shared/state/handoffs/acks/<date>-<first 8
// of the old session's id>.json when the successor's first prompt confirms it.
// From then on the uncommitted files, commits, worktrees and PRs are the
// successor's.
//
// Why (2026-12-24): all nine "left open" marks since the status line were on
// tabs that had just handed off and said "done". Without the folder nothing
// was handed off.

const fs = require('fs');
const os = require('os');
const path = require('path');

/** When the latest successor confirmed it, in ms, or 0. */
function handedOffAt(sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length < 8) return 0;
  const dir = path.join(os.homedir(), '.claude-shared', 'state', 'handoffs', 'acks');
  let at = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith(`-${sessionId.slice(0, 8)}.json`)) at = Math.max(at, fs.statSync(path.join(dir, name)).mtimeMs);
    }
  } catch (_) {}
  return at;
}

module.exports = { handedOffAt };
