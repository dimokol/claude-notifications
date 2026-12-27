// lib/settled-while-working.js — takes the mark off a working tab as soon as
// its session writes "Settled: <question>" or "Can wait: <question>".
//
// Terminal Resume keeps showing an open question while a wake-up works. The
// hooks only see what the session wrote once the turn ends, so the extension
// reads the new lines of its transcript until then.
//
// Why (2026-12-27): he answered two tabs' questions in a third tab. The answer
// woke both, and they kept the mark for the 6 and 9 minutes they worked on it.

const fs = require('fs');
const path = require('path');
const { getAttentionDir, readAttentionState, writeAttentionState } = require('./attention-state');
const { logTransition } = require('./attention-log');
const { savedAsks, asksNow } = require('./stop-classifier');

const CHECK_MS = 2000;
const FIRST_READ = 1024 * 1024; // the wake-up is seconds old when its tab is first seen
const MAX_READ = 8 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const MENTIONS = /settled|can wait/i;
// A text with a status line is a finished reply: its Stop hook writes the file in a moment.
const FINISHED = /status:/i;

/** A tab that works, or did when it asked for a permission, under an open question. */
function isMarked(s) {
  return !!(s && s.openAsk && s.declares && s.transcriptPath && (s.state === 'working' || s.reason === 'permission'));
}

/** Transcript entries added since the last call that may hold one of the lines. */
function newEntries(tab) {
  let fd;
  try {
    fd = fs.openSync(tab.state.transcriptPath, 'r');
    const { size } = fs.fstatSync(fd);
    if (!(tab.offset <= size)) tab.offset = Math.max(0, size - FIRST_READ);
    const from = Math.max(tab.offset, size - MAX_READ);
    if (size <= from) return [];
    const buf = Buffer.alloc(size - from);
    const end = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, from)).lastIndexOf(10) + 1;
    tab.offset = from + end; // a line still being written is read next time
    const out = [];
    for (const line of buf.toString('utf8', 0, end).split('\n')) {
      if (!MENTIONS.test(line) || FINISHED.test(line)) continue;
      try { out.push(JSON.parse(line)); } catch (_) {} // cut at the start of the window
    }
    return out;
  } catch (_) {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
}

/** @returns {() => string[]} one check of all sessions; it returns those whose mark it took off */
function createSettledCheck({ write = writeAttentionState } = {}) {
  let dirChanged = 0;
  const fileChanged = new Map(); // file name -> mtime when last read
  const marked = new Map(); // session id -> { state, offset }

  // Every write replaces the file, which changes the folder's time. So a check
  // with no news is one stat, however many sessions left a file there.
  function findMarked() {
    const dir = getAttentionDir();
    const changed = fs.statSync(dir).mtimeMs;
    if (changed === dirChanged) return;
    for (const name of fs.readdirSync(dir)) {
      if (path.extname(name) !== '.json') continue;
      let at;
      try { at = fs.statSync(path.join(dir, name)).mtimeMs; } catch (_) { continue; }
      if (fileChanged.get(name) === at) continue;
      fileChanged.set(name, at);
      if (at < Date.now() - DAY_MS) continue;
      const id = path.basename(name, '.json');
      const state = readAttentionState(id);
      if (isMarked(state)) marked.set(id, { ...marked.get(id), state });
      else marked.delete(id);
    }
    dirChanged = changed;
  }

  return function check() {
    try { findMarked(); } catch (_) { return []; } // no session wrote a state yet
    const done = [];
    for (const [id, tab] of marked) {
      const entries = newEntries(tab);
      if (entries.length === 0) continue;
      const { state } = tab;
      const asks = asksNow(state, entries);
      if (asks.some(q => q.holds)) continue;
      const newest = asks.length > 0 ? asks[asks.length - 1].text : '';
      const next = state.state === 'working' ? { state: 'working', reason: 'settled', detail: '' } : state;
      // Written with the time of the wake-up: a hook that wrote since then wins.
      const res = write(id, { ...next, openAsk: false, ask: newest, asks }, { now: Date.parse(state.updatedAt) });
      marked.delete(id);
      if (!res.written) continue;
      logTransition({
        sessionId: id, previous: res.previous, next: { ...next, detail: savedAsks(state).map(q => q.text).join(' / ') },
        event: 'settled', cwd: state.cwd, transcriptPath: state.transcriptPath
      });
      done.push(id);
    }
    return done;
  };
}

module.exports = { createSettledCheck, CHECK_MS };
