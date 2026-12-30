// lib/attention-state.js — the per-session state file shared with Terminal
// Resume: ~/.claude-shared/session-attention/<sessionId>.json. Terminal Resume
// draws the tab mark from it; we notify from the same transition, so the tab
// and the banner can't disagree. Format (v1) is owned by that repo's spec;
// renaming or removing a field breaks its reader, adding one is safe.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CARRY_OVER = ['cwd', 'configDir', 'claudePid', 'shellPid', 'transcriptPath'];
// openAsk: a question he hasn't answered, so the mark stays needs-you while the
// session works on. ask: the question to show. asks: all open ones, oldest
// first, as { text, holds }; holds is always true now (lib/stop-classifier.js).
// told: the questions hook-user-prompt.js has reminded a woken session of.
// mail: direct mail still unanswered.
// declares: the session writes status lines, so a missing one means something.
// shells: background shells at the last stop, as { id, old } (lib/stop-classifier.js).
// All survive until a writer sets them again; falsy or empty clears.
const STICKY = ['openAsk', 'ask', 'asks', 'told', 'mail', 'declares', 'shells'];
const NOTIFY_STATES = new Set(['needs-you', 'done']);
// Reasons a Stop produces. A repeat of the same one means a wake-up turn with
// no prompt in between (another background agent finished), not news.
const STOP_REASONS = new Set(['stop', 'raised', 'undeclared', 'declared', 'left-open', 'peer-gone', 'stale']);

function getAttentionDir() {
  return path.join(os.homedir(), '.claude-shared', 'session-attention');
}

function getAttentionPath(sessionId) {
  if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) return null;
  return path.join(getAttentionDir(), `${sessionId}.json`);
}

function readAttentionState(sessionId) {
  const p = getAttentionPath(sessionId);
  if (!p) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

/**
 * Write the whole file (tmp + rename). Drops the write when the file already
 * holds a newer event: Stop/PermissionRequest hooks run async, so one can
 * finish after the next prompt's synchronous write.
 * @returns {{written: boolean, previous: object|null}}
 */
function writeAttentionState(sessionId, fields, { now = Date.now() } = {}) {
  const p = getAttentionPath(sessionId);
  if (!p) return { written: false, previous: null };
  const previous = readAttentionState(sessionId);
  if (previous && Date.parse(previous.updatedAt) > now) return { written: false, previous };

  const f = fields || {};
  const state = {
    v: 1,
    sessionId,
    agent: 'claude',
    state: f.state,
    reason: f.reason || '',
    detail: f.detail || ''
  };
  for (const key of CARRY_OVER) {
    const value = f[key] !== undefined && f[key] !== null && f[key] !== '' && f[key] !== 0
      ? f[key]
      : (previous ? previous[key] : undefined);
    if (value !== undefined) state[key] = value;
  }
  for (const key of STICKY) {
    const value = f[key] !== undefined ? f[key] : (previous ? previous[key] : undefined);
    if (Array.isArray(value) ? value.length > 0 : value) state[key] = value;
  }
  // Only on a wait nothing can end: when lib/stale-waits.js turns it into needs-you.
  if (f.staleAt) state.staleAt = f.staleAt;
  // The open sessions that wait names: no limit while one of them is open.
  if (Array.isArray(f.peers) && f.peers.length > 0) state.peers = f.peers;
  // Since when lib/stale-waits.js gets no answer from agent-chat about them.
  if (f.unansweredSince) state.unansweredSince = f.unansweredSince;
  state.updatedAt = new Date(now).toISOString();

  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, p);
    return { written: true, previous };
  } catch (_) {
    return { written: false, previous };
  }
}

/** Notify only when entering needs-you or done. Question/permission repeats
 *  pass through: back-to-back questions are real and stage dedup handles the
 *  platform's duplicate events. */
function shouldNotifyTransition(previous, next) {
  if (!next || !NOTIFY_STATES.has(next.state)) return false;
  // The same unanswered question after a wake-up isn't news. A new one is, once
  // the old ones are settled.
  if (previous && previous.openAsk && next.openAsk && STOP_REASONS.has(next.reason)) {
    // Without status lines the finished work next to it is news: 85 of 876 endings
    // of real turns went silent here (2026-12-30).
    if (!next.declares) return !next.quiet && !(previous.state === 'needs-you' && STOP_REASONS.has(previous.reason));
    if (!previous.asks || !next.asks) return false;
    return !previous.asks.some(q => next.asks.some(n => n.text === q.text));
  }
  if (previous && previous.state === next.state && previous.reason === next.reason && STOP_REASONS.has(next.reason)) {
    return false;
  }
  return true;
}

module.exports = { getAttentionDir, getAttentionPath, readAttentionState, writeAttentionState, shouldNotifyTransition };
