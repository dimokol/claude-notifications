#!/usr/bin/env node
// scripts/attention-audit.js — list tab marks from the attention log that look
// wrong. Reports only; classifier changes go to Dimokritos one at a time, with
// these lines as evidence.
//
//   node scripts/attention-audit.js [--since 7d] [--log FILE]
//
// Reads ~/.claude-shared/session-attention/log.jsonl and log.1.jsonl (written
// by lib/attention-log.js). Suspects, first match wins per line:
//   needs-you/stop whose message announces closing,
//   needs-you/stop whose message says it waits on a peer, PR, CI or session,
//   needs-you/stop whose message asks nothing (a question carried over from
//     an earlier stop is intended, so those are skipped),
//   waiting/* or done/* whose message asks him something.

const fs = require('fs');
const path = require('path');
const { getAttentionDir } = require('../lib/attention-state');
const { asksUser } = require('../lib/stop-classifier');

const CLOSING = /\b(clos(e|es|ing)|end(s|ing)?) (this|the|my) (session|tab)\b|\bclosing (now|it|up)\b|\bsigning off\b|\bspawn-session close\b/i;
const WAITS_ELSEWHERE = /\bwait(s|ing)? (on|for) (the |a |an |its |my |this )?(peer|pr\b|pull request|ci\b|checks?\b|review|build|deploy|merge|other session|another session|session|agent|reply|answer from|[a-z]+'s (reply|answer|review))|\b(once|when|after|until) (ci|the (build|checks?|pr|deploy|review|peer|other session))\b/i;

const GROUPS = [
  { key: 'closing', title: 'needs-you, but the message announces closing' },
  { key: 'elsewhere', title: 'needs-you, but it waits on a peer, PR, CI or another session' },
  { key: 'no-ask', title: 'needs-you, but the message asks nothing' },
  { key: 'quiet-ask', title: 'waiting/done, but the message asks him something' }
];

function suspectOf(e) {
  const tail = typeof e.tail === 'string' ? e.tail : '';
  if (!tail) return null; // only Stop lines carry the message
  if (e.state === 'needs-you' && e.reason === 'stop') {
    if (CLOSING.test(tail)) return 'closing';
    if (WAITS_ELSEWHERE.test(tail)) return 'elsewhere';
    const carried = e.detail && !tail.includes(e.detail);
    if (!carried && !asksUser(tail)) return 'no-ask';
    return null;
  }
  if ((e.state === 'waiting' || e.state === 'done') && asksUser(tail)) return 'quiet-ask';
  return null;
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

function oneLine(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? '…' + t.slice(-(max - 1)) : t;
}

function format({ groups, scanned }) {
  const lines = [];
  const total = GROUPS.reduce((n, g) => n + groups[g.key].length, 0);
  lines.push(`${scanned} mark changes read, ${total} look wrong.`);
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
  console.log(format(audit(readLog(files), { since })));
}

module.exports = { suspectOf, audit, format, readLog, parseSince };
