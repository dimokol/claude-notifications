#!/usr/bin/env node
// scripts/attention-audit.js — list tab marks from the attention log worth a
// look. Reports only; classifier changes go to Dimokritos one at a time, with
// these lines as evidence.
//
//   node scripts/attention-audit.js [--since 7d] [--log FILE]
//
// Reads ~/.claude-shared/session-attention/log.jsonl and log.1.jsonl (written
// by lib/attention-log.js). Groups:
//   undeclared: the reply had no status line,
//   raised: it said waiting or done, but something was left for him,
//   stale: it waited two hours on something that couldn't wake it,
//   quiet-question: waiting or done with a question near the end that the
//     safety check let through. This is where a lost question would show up.

const fs = require('fs');
const path = require('path');
const { getAttentionDir } = require('../lib/attention-state');
const { parseStatus } = require('../lib/declared-status');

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
  console.log(format(audit(readLog(files), { since })));
}

module.exports = { suspectOf, audit, format, readLog, parseSince };
