#!/usr/bin/env node
// scripts/attention-audit.js — list tab marks from the attention log worth a
// look. Reports only; classifier changes go to Dimokritos one at a time, with
// these lines as evidence.
//
//   node scripts/attention-audit.js [--since 7d] [--log FILE]
//   node scripts/attention-audit.js --wrong [--since 7d]
//
// Reads ~/.claude-shared/session-attention/log.jsonl and log.1.jsonl (written
// by lib/attention-log.js). Groups:
//   undeclared: the reply had no status line,
//   raised: it said waiting or done, but something was left for him,
//   stale: it waited two hours on something that couldn't wake it,
//   quiet-question: waiting or done with a question near the end that the
//     safety check let through. This is where a lost question would show up.
//
// --wrong names only what was wrong nearly every time (2026-12-28): a mark from the
// close check or the two-hour limit, a mark that went off and came back more than three
// times in a tab on one day, and an open tab whose status line says something else.
// Run it before you change how marks work. Nothing runs it on its own: the hook has
// already logged all of this, so a timer would only read the same lines again.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { getAttentionDir, readAttentionState } = require('../lib/attention-state');
const { parseStatus } = require('../lib/declared-status');
const { openSessions } = require('../lib/peer-status');

const GROUPS = [
  { key: 'undeclared', title: 'needs-you, because the reply has no status line' },
  { key: 'raised', title: 'said waiting or done, raised to needs-you' },
  { key: 'stale', title: 'waited two hours with nothing to wake it' },
  { key: 'quiet-question', title: 'waiting/done, with a question near the end' }
];

function suspectOf(e) {
  if (['undeclared', 'raised', 'stale'].includes(e.reason)) return e.reason;
  if (e.state !== 'waiting' && e.state !== 'done') return null;
  return /\?(\s|[*_)"'`\u201d]|$)/.test(parseStatus(e.tail).body) ? 'quiet-question' : null;
}

function readLog(files) {
  const out = [];
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch (_) {}
    }
  }
  return out.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

function parseSince(s, now) {
  const m = /^(\d+)([hd])$/.exec(s || '');
  if (!m) return 0;
  return now - Number(m[1]) * (m[2] === 'h' ? 3600e3 : 86400e3);
}

/** Group the suspects: { key -> entries[] }, plus how many lines were read. */
function audit(entries, { since = 0 } = {}) {
  const groups = Object.fromEntries(GROUPS.map(g => [g.key, []]));
  let scanned = 0;
  for (const e of entries) {
    if (!e || Date.parse(e.ts) < since) continue;
    scanned++;
    const key = suspectOf(e);
    if (key) groups[key].push(e);
  }
  return { groups, scanned };
}

const MAX_BACK = 3;
const WHY = {
  'left-open': 'marked for something left open',
  stale: 'marked after two hours of waiting',
  back: 'the mark went off and came back',
  disagree: 'the status line and the tab disagree'
};

/** The marks in the log that are most likely wrong, as { why, ts, title, sessionId, detail }. */
function likelyWrong(entries, { since = 0 } = {}) {
  const found = [];
  const tabs = new Map();
  for (const e of entries) {
    if (!e || !e.state || !(Date.parse(e.ts) >= since)) continue;
    const { sessionId, title } = e;
    const day = `${sessionId} ${e.ts.slice(0, 10)}`;
    if (!tabs.has(day)) tabs.set(day, { sessionId, back: 0 });
    const tab = tabs.get(day);
    Object.assign(tab, { title, ts: e.ts });
    if (e.state === 'needs-you' && (e.reason === 'left-open' || e.reason === 'stale')) found.push({ why: e.reason, ts: e.ts, title, sessionId, detail: e.detail });
    if (e.him) tab.marked = tab.off = false; // he wrote, so whatever comes next is news
    else if (e.state === 'needs-you' && e.reason !== 'permission' && e.reason !== 'question') {
      if (tab.off) tab.back++;
      tab.marked = true;
      tab.off = false;
    } else if (tab.marked && (e.event === 'settled' || e.state === 'waiting' || e.state === 'done')) tab.off = true;
  }
  for (const { sessionId, title, ts, back } of tabs.values()) if (back > MAX_BACK) found.push({ why: 'back', ts, title, sessionId, detail: `${back} times` });
  return found.sort((a, b) => a.ts.localeCompare(b.ts));
}

/** Open tabs whose status line shows something else than their mark. said: where the
 *  shared status line keeps what a reply ends with; it shows that until the hook writes. */
function disagreeing({ said = path.join(os.homedir(), '.cache', 'shared-statusline', 'said'), sessions = openSessions, now = Date.now() } = {}) {
  const found = [];
  for (const { id, name } of sessions()) {
    try {
      const file = path.join(said, id);
      const at = fs.statSync(file).mtimeMs;
      if (at > now - 60 * 1000 || at <= fs.statSync(path.join(getAttentionDir(), `${id}.json`)).mtimeMs) continue;
      const line = fs.readFileSync(file, 'utf8').trim();
      const { state, openAsk } = readAttentionState(id);
      if (openAsk || state === 'working' || line.startsWith({ 'needs-you': 'needs you' }[state] || state)) continue;
      found.push({ why: 'disagree', ts: new Date(now).toISOString(), title: name || '', sessionId: id, detail: `the status line says "${oneLine(line, 60)}", the tab says ${state}` });
    } catch (_) {} // no such file: nothing to compare
  }
  return found;
}

function oneLine(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? '…' + t.slice(-(max - 1)) : t;
}

function format({ groups, scanned }) {
  const lines = [];
  const total = GROUPS.reduce((n, g) => n + groups[g.key].length, 0);
  lines.push(`${scanned} mark changes read, ${total} to look at.`);
  for (const g of GROUPS) {
    const list = groups[g.key];
    if (!list.length) continue;
    lines.push('', `${g.title} (${list.length})`);
    for (const e of list) {
      const when = String(e.ts).slice(5, 16).replace('T', ' ');
      const who = e.title ? `"${oneLine(e.title, 50)}"` : '(no title)';
      lines.push(`  ${when}  ${path.basename(e.project || '') || '?'}  ${who}  ${String(e.sessionId).slice(0, 8)}  ${e.to}`);
      lines.push(`    ends: ${oneLine(e.tail, 110)}`);
    }
  }
  return lines.join('\n');
}

if (require.main === module) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const dir = getAttentionDir();
  const logArg = arg('log', '');
  const files = logArg ? [logArg] : [path.join(dir, 'log.1.jsonl'), path.join(dir, 'log.jsonl')];
  const since = parseSince(arg('since', '7d'), Date.now());
  if (process.argv.includes('--wrong')) {
    const found = [...likelyWrong(readLog(files), { since }), ...disagreeing()];
    for (const f of found) console.log(`${f.ts.slice(0, 16).replace('T', ' ')}  "${oneLine(f.title, 50)}" (${String(f.sessionId).slice(0, 8)}): ${WHY[f.why]}. ${oneLine(f.detail, 160)}`);
    console.log(`${found.length} marks that look wrong`);
  } else {
    console.log(format(audit(readLog(files), { since })));
  }
}

module.exports = { suspectOf, audit, format, readLog, parseSince, likelyWrong, disagreeing };
