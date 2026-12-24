// lib/stale-waits.js — a session that said "waiting on X" with no background
// task, cron or unanswered mail behind it can't wake up by itself. After two
// hours its tab turns to needs-you, so a forgotten wait doesn't stay quiet.
// The Stop hook sets the time limit; the extension runs the sweep, because no
// hook fires in a session that sits still.

const fs = require('fs');
const path = require('path');
const { getAttentionDir, readAttentionState, writeAttentionState } = require('./attention-state');
const { logTransition } = require('./attention-log');

const STALE_MS = 2 * 60 * 60 * 1000;

function staleAt(now) {
  return new Date(now + STALE_MS).toISOString();
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** @returns {string[]} the sessions it turned to needs-you */
function sweepStaleWaits({ now = Date.now(), isAlive = alive } = {}) {
  const raised = [];
  let names;
  try { names = fs.readdirSync(getAttentionDir()); } catch (_) { return raised; }
  for (const name of names) {
    if (path.extname(name) !== '.json') continue;
    const s = readAttentionState(path.basename(name, '.json'));
    if (!s || s.state !== 'waiting' || !(Date.parse(s.staleAt) <= now) || !isAlive(s.claudePid)) continue;
    const next = { state: 'needs-you', reason: 'stale', detail: `still waiting on ${s.detail || 'something'}, and nothing can wake it`.slice(0, 120) };
    const res = writeAttentionState(s.sessionId, next, { now });
    if (!res.written) continue;
    logTransition({ sessionId: s.sessionId, previous: res.previous, next, event: 'stale', cwd: s.cwd, transcriptPath: s.transcriptPath, now });
    raised.push(s.sessionId);
  }
  return raised;
}

module.exports = { staleAt, sweepStaleWaits, STALE_MS };
