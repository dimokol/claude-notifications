// attention-audit.js --wrong: names only the marks that are most likely wrong.
const { sandboxHome } = require('./helpers');
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { likelyWrong, disagreeing } = require('../scripts/attention-audit');
const { getAttentionDir, writeAttentionState } = require('../lib/attention-state');
const { logTransition, getLogPath } = require('../lib/attention-log');

const START = Date.parse('2026-12-28T08:00:00Z');
let minute = 0;
const line = (sessionId, event, state, reason, more) => ({ ts: new Date(START + ++minute * 60e3).toISOString(), sessionId, title: `Tab ${sessionId}`, event, state, reason, detail: 'ship it?', ...more });
beforeEach(() => { minute = 0; fs.rmSync(getAttentionDir(), { recursive: true, force: true }); });

test('a normal day says nothing', () => {
  const log = [];
  for (let i = 0; i < 6; i++) { // he answers, it finishes, he writes, it asks
    log.push(line('a', 'Stop', 'needs-you', 'stop'), line('a', 'UserPromptSubmit', 'working', 'prompt', { him: true }),
      line('a', 'Stop', 'done', 'declared'), line('a', 'UserPromptSubmit', 'working', 'prompt', { him: true }));
  }
  assert.deepEqual(likelyWrong(log), []);
});

test('a mark from the close check or the two-hour limit is reported', () => {
  const found = likelyWrong([
    line('a', 'Stop', 'needs-you', 'left-open', { detail: 'worktree x still there' }),
    line('b', 'stale', 'needs-you', 'stale', { detail: 'still waiting on the build, nothing can wake it' }),
    line('c', 'Stop', 'needs-you', 'stop')
  ]);
  assert.deepEqual(found.map(f => [f.why, f.title]), [['left-open', 'Tab a'], ['stale', 'Tab b']]);
  assert.match(found[0].detail, /worktree x/);
});

test('a mark that goes off and comes back more than three times is reported once', () => {
  // 2026-12-28: "Can wait:" took one tab's mark off 23 times, and each turn brought it back.
  const log = (times) => {
    const out = [line('a', 'Stop', 'needs-you', 'stop')];
    for (let i = 0; i < times; i++) out.push(line('a', 'UserPromptSubmit', 'working', 'prompt'), line('a', 'settled', 'working', 'prompt'), line('a', 'Stop', 'needs-you', 'stop'));
    return out;
  };
  assert.deepEqual(likelyWrong(log(3)), []);
  const found = likelyWrong(log(4));
  assert.deepEqual(found.map(f => [f.why, f.detail]), [['back', '4 times']]);
});

test('a wake-up that keeps the mark is no loss', () => {
  const log = [];
  for (let i = 0; i < 9; i++) log.push(line('a', 'Stop', 'needs-you', 'stop'), line('a', 'UserPromptSubmit', 'working', 'prompt'));
  assert.deepEqual(likelyWrong(log), []);
});

test('coming back is counted per day', () => {
  // Twice a day for a week is no fault; the old count was for one day's log.
  const out = [];
  for (let day = 0; day < 7; day++) {
    minute = day * 24 * 60;
    out.push(line('a', 'Stop', 'needs-you', 'stop'));
    for (let i = 0; i < 2; i++) out.push(line('a', 'settled', 'working', 'prompt'), line('a', 'Stop', 'needs-you', 'stop'));
  }
  assert.deepEqual(likelyWrong(out), []);
});

test('only the time asked for counts', () => {
  const old = line('a', 'Stop', 'needs-you', 'left-open');
  assert.deepEqual(likelyWrong([old], { since: Date.parse(old.ts) + 1 }), []);
});

test('the log says whether he wrote', () => {
  const next = { state: 'working', reason: 'prompt', declares: true };
  logTransition({ sessionId: 's', previous: null, next, event: 'UserPromptSubmit', him: true });
  logTransition({ sessionId: 's', previous: null, next, event: 'UserPromptSubmit' });
  assert.deepEqual(fs.readFileSync(getLogPath(), 'utf8').trim().split('\n').map(l => JSON.parse(l).him), [true, undefined]);
});

test('an open tab whose status line says something else is reported', () => {
  const said = path.join(sandboxHome, 'said');
  fs.mkdirSync(said, { recursive: true });
  const now = Date.now();
  const tab = (id, text, state, more) => {
    writeAttentionState(id, { state, reason: 'stop', declares: true, ...more });
    fs.writeFileSync(path.join(said, id), text);
    return { id, name: `Tab ${id}` };
  };
  const tabs = [
    tab('same', 'needs you', 'needs-you'),
    tab('wait', 'waiting on the build', 'waiting'),
    tab('late', 'done', 'needs-you'),
    tab('older', 'done', 'working', { openAsk: true }),
    tab('busy', 'done', 'working')
  ];
  const later = now + 10 * 60e3;
  const at = (id, ms) => fs.utimesSync(path.join(said, id), new Date(ms), new Date(ms));
  for (const { id } of tabs) at(id, now + 5000);
  assert.deepEqual(disagreeing({ said, sessions: () => tabs, now: later }).map(f => [f.title, f.detail]),
    [['Tab late', 'the status line says "done", the tab says needs-you']]);
  // The hook wrote after the reply's own line, so the status line shows the hook's.
  at('late', now - 5000);
  assert.deepEqual(disagreeing({ said, sessions: () => tabs, now: later }), []);
  // A reply that is just ending: its Stop hook isn't through yet.
  at('late', later - 2000);
  assert.deepEqual(disagreeing({ said, sessions: () => tabs, now: later }), []);
  assert.deepEqual(disagreeing({ said: path.join(sandboxHome, 'none'), sessions: () => tabs, now: later }), []);
});
