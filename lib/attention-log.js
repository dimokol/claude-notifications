// lib/attention-log.js — append one JSONL line each time a session's tab mark
// changes, to ~/.claude-shared/session-attention/log.jsonl.
//
// Why: the per-session state file only holds the latest mark, so a wrong ⚠
// (e.g. a "Closing this session now." Stop that fell through to needs-you/stop)
// leaves no trace once the session moves on. scripts/attention-audit.js reads
// this log to list marks that look wrong.
//
// Only for sessions that write status lines: the audit judges those, and nobody
// else reads the file. From 3.11.0 to 3.14.1 it also kept the ends of everyone
// else's replies.
//
// Local only, never sent anywhere. Every write is best-effort: a failure here
// must never break or slow the hook, and nothing is printed (UserPromptSubmit
// stdout lands in the model's context).

const fs = require('fs');
const path = require('path');
const { getAttentionDir } = require('./attention-state');

// 2 MB lasted 3 days (2026-12-30), so a mark could be gone before anyone looked at it.
const MAX_BYTES = 5 * 1024 * 1024; // a week or more, with log.1.jsonl
const TAIL_CHARS = 300;
const TITLE_CHARS = 80;
// Claude Code rewrites the custom-title record every few turns, so the tail
// of the transcript holds it; the first prompt sits in the head.
const SCAN_BYTES = 256 * 1024;

function getLogPath() {
  return path.join(getAttentionDir(), 'log.jsonl');
}

function readChunk(file, fromEnd) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, SCAN_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
    return buf.toString('utf8');
  } catch (_) {
    return '';
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch (_) {} // cut lines at chunk edges
  }
  return out;
}

function promptText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const block = content.find(b => b && b.type === 'text' && typeof b.text === 'string');
  return block ? block.text : '';
}

function shorten(text, max) {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

/** The session's custom title (/rename, spawn-session --name), else the first
 *  line of its first real prompt, else ''. */
function sessionTitle(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return '';
  const tail = parseLines(readChunk(transcriptPath, true));
  for (let i = tail.length - 1; i >= 0; i--) {
    const o = tail[i];
    if (o && o.type === 'custom-title' && typeof o.customTitle === 'string' && o.customTitle.trim()) {
      return shorten(o.customTitle, TITLE_CHARS);
    }
  }
  for (const o of parseLines(readChunk(transcriptPath, false))) {
    if (!o || o.type !== 'user' || o.isMeta || o.isSidechain || !o.message) continue;
    const text = promptText(o.message.content).trim();
    if (!text || text.startsWith('<')) continue; // slash-command and reminder wrappers
    return shorten(text.split('\n')[0], TITLE_CHARS);
  }
  return '';
}

function tailOf(msg) {
  if (typeof msg !== 'string' || !msg) return '';
  return msg.length > TAIL_CHARS ? msg.slice(-TAIL_CHARS) : msg;
}

/** True when the tab mark actually moves: a new state, or the same state for a
 *  different reason. */
function markChanged(previous, next) {
  if (!next) return false;
  if (!previous) return true;
  return previous.state !== next.state || previous.reason !== next.reason;
}

/**
 * Append one line when the mark changed. Rotates to log.1.jsonl (replacing
 * the old one) once log.jsonl reaches maxBytes.
 * @returns {boolean} whether a line was written
 */
function logTransition({ sessionId, previous, next, event, him, cwd, transcriptPath, lastMessage, now = Date.now(), maxBytes = MAX_BYTES }) {
  try {
    if (!sessionId || !markChanged(previous, next)) return false;
    if (!next.declares && !(previous && previous.declares)) return false;
    const entry = {
      ts: new Date(now).toISOString(),
      sessionId,
      title: sessionTitle(transcriptPath),
      project: cwd || '',
      event: event || '',
      ...(him && { him }), // the user wrote, not a peer or a task
      from: previous ? `${previous.state}/${previous.reason || ''}` : '',
      to: `${next.state}/${next.reason || ''}`,
      state: next.state,
      reason: next.reason || '',
      detail: next.detail || '',
      tail: tailOf(lastMessage),
      ...(next.lookup && { lookup: next.lookup }) // agent-chat didn't answer who is open
    };
    append(entry, maxBytes);
    return true;
  } catch (_) {
    return false;
  }
}

function append(entry, maxBytes) {
  const file = getLogPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, path.join(path.dirname(file), 'log.1.jsonl'));
  } catch (_) {} // no log yet, or another hook rotated it first
  fs.appendFileSync(file, JSON.stringify(entry) + '\n');
}

/** One line per note of lib/same-question.js, so its hits and misses can be counted. */
function logSameQuestion({ sessionId, transcriptPath, cwd, found, now = Date.now() }) {
  try {
    append({ ts: new Date(now).toISOString(), sessionId, title: sessionTitle(transcriptPath), project: cwd || '', event: 'SameQuestion',
      other: found.id, otherTitle: found.title, mine: found.mine, theirs: found.question, score: Number(found.score.toFixed(2)) }, MAX_BYTES);
  } catch (_) {}
}

/** For the Uninstall command. The state files next to it are shared with other tools. */
function removeLog() {
  fs.rmSync(path.join(getAttentionDir(), 'cases'), { recursive: true, force: true }); // lib/mark-case.js
  for (const name of ['log.jsonl', 'log.1.jsonl']) fs.rmSync(path.join(getAttentionDir(), name), { force: true });
}

module.exports = { getLogPath, sessionTitle, markChanged, logTransition, logSameQuestion, removeLog, MAX_BYTES, TAIL_CHARS };
