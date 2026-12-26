// lib/stale-waits.js — a session that said "waiting on X" with no background
// task, cron or unanswered mail behind it can't wake up by itself. After two
// hours its tab turns to needs-you, so a forgotten wait doesn't stay quiet.
// The Stop hook sets the time limit; the extension runs the sweep, because no
// hook fires in a session that sits still.
//
// A wait that names an open agent-chat session (`peers`) can be ended by its
// mail, so the limit only counts once every one of them closed. Why
// (2026-12-24): a tab waiting on a forward from the PC was marked "nothing can
// wake it" while the sender was open.
//
// The Stop hook looks the names up once, and that lookup can fail, for all of
// them or for one. So they are looked up again here first (2026-12-26, two tabs).
// While agent-chat doesn't answer, the mark stays quiet for another two hours,
// counted from the first try: the Mac may have slept through the limit.

const fs = require('fs');
const path = require('path');
const { getAttentionDir, readAttentionState, writeAttentionState } = require('./attention-state');
const { logTransition } = require('./attention-log');
const { openPeersIn } = require('./peer-status');

const STALE_MS = 2 * 60 * 60 * 1000;

function staleAt(now) {
  return new Date(now + STALE_MS).toISOString();
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** @returns {Promise<string[]>} the sessions it turned to needs-you */
async function sweepStaleWaits({ now = Date.now(), isAlive = alive, openPeers = openPeersIn } = {}) {
  const raised = [];
  let names;
  try { names = fs.readdirSync(getAttentionDir()); } catch (_) { return raised; }
  for (const name of names) {
    if (path.extname(name) !== '.json') continue;
    const s = readAttentionState(path.basename(name, '.json'));
    if (!s || s.state !== 'waiting' || !(Date.parse(s.staleAt) <= now) || !isAlive(s.claudePid)) continue;
    const peers = Array.isArray(s.peers) ? s.peers : [];
    const { open, answered } = await openPeers(s.detail);
    // Written with the time of the wait itself: this is no news, and must not beat a reply being written.
    const note = (more) => writeAttentionState(s.sessionId, { ...s, unansweredSince: undefined, ...more }, { now: Date.parse(s.updatedAt) || now });
    if (open.length > 0) {
      if (s.unansweredSince || open.join() !== peers.join()) note({ peers: open });
      continue;
    }
    if (!answered) {
      if (!s.unansweredSince) note({ unansweredSince: new Date(now).toISOString() });
      if (!(Date.parse(s.unansweredSince) + STALE_MS <= now)) continue;
    }
    const why = !answered ? "and agent-chat didn't answer whether that session is still open"
      : peers.length > 0 ? `${peers.join(' and ')} closed` : 'nothing can wake it';
    const next = { state: 'needs-you', reason: 'stale', detail: `still waiting on ${s.detail || 'something'}`.slice(0, 118 - why.length) + `, ${why}` };
    // A reply written while agent-chat answered is newer than `now`, so this write is dropped.
    const res = writeAttentionState(s.sessionId, next, { now });
    if (!res.written) continue;
    logTransition({ sessionId: s.sessionId, previous: res.previous, next, event: 'stale', cwd: s.cwd, transcriptPath: s.transcriptPath, now });
    raised.push(s.sessionId);
  }
  return raised;
}

module.exports = { staleAt, sweepStaleWaits, STALE_MS };
