// lib/stale-waits.js — a session that said "waiting on X" with no background
// task, cron or unanswered mail behind it can't wake up by itself. After two
// hours its tab turns to needs-you, so a forgotten wait doesn't stay quiet.
// The Stop hook sets the time limit; the extension runs the sweep, because no
// hook fires in a session that sits still.
//
// A wait that names an open session (`peers`) can be ended by it, so the limit
// only counts once every one of them closed. One for his answer in another tab
// gets no limit: that tab has its own mark. Why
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
const { openPeersIn, alive } = require('./peer-status');

const STALE_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = `(${MONTHS.join('|')})[a-z]*`;
const DATE = new RegExp(`\\b(\\d{4})-(\\d\\d)-(\\d\\d)\\b|\\b(\\d{1,2})(?:st|nd|rd|th)? ${MONTH}\\b|\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g');
const MAX_DAYS = 60; // "the 3 December mail" is over, not eleven months away

/** The start of the last day the text names, in ms, or 0: only a day from tomorrow on. */
function namedDay(text, now) {
  const today = new Date(now);
  let last = 0;
  for (const [, y, m, d, d1, m1, m2, d2] of String(text || '').matchAll(DATE)) {
    const month = y ? Number(m) - 1 : MONTHS.indexOf(m1 || m2);
    const dayOfMonth = Number(d || d1 || d2);
    for (const year of y ? [Number(y)] : [today.getFullYear(), today.getFullYear() + 1]) {
      const day = new Date(year, month, dayOfMonth);
      const at = day.getTime();
      if (day.getMonth() === month && at > now && at < now + MAX_DAYS * DAY_MS) last = Math.max(last, at);
    }
  }
  return last;
}

/** When a wait nothing can end turns to needs-you: after two hours, or on the day it names.
 *  Why the day (2026-12-29): a wait for a release planned nine days later was marked.
 *  Something he put off ("the charger, later") comes back after a day (2027-01-01). */
function staleAt(now, text) {
  const limit = /\blater\b/i.test(text || '') ? DAY_MS : STALE_MS;
  return new Date(Math.max(now + limit, namedDay(text, now))).toISOString();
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
      : peers.length > 0 ? `${peers.join(' and ')} closed` : 'nothing can wake it, write "check" here';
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
