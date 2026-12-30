const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getAttentionDir, getAttentionPath, readAttentionState, writeAttentionState, shouldNotifyTransition } = require('../lib/attention-state');

test('the state dir lives under ~/.claude-shared/session-attention', () => {
  assert.equal(getAttentionDir(), path.join(sandboxHome, '.claude-shared', 'session-attention'));
});

test('writes the spec format whole, readable back', () => {
  const r = writeAttentionState('s-1', { state: 'needs-you', reason: 'stop', detail: 'hi', cwd: '/p', configDir: '/c', claudePid: 9, shellPid: 8, transcriptPath: '/t' }, { now: 1000 });
  assert.equal(r.written, true);
  const s = readAttentionState('s-1');
  assert.deepEqual(s, {
    v: 1, sessionId: 's-1', agent: 'claude', state: 'needs-you', reason: 'stop', detail: 'hi',
    cwd: '/p', configDir: '/c', claudePid: 9, shellPid: 8, transcriptPath: '/t',
    updatedAt: new Date(1000).toISOString()
  });
  assert.deepEqual(fs.readdirSync(getAttentionDir()).filter(n => n.includes('.tmp')), []);
});

test('an event without pids keeps the ones already in the file', () => {
  writeAttentionState('s-2', { state: 'needs-you', reason: 'stop', claudePid: 5, shellPid: 4, cwd: '/p' }, { now: 1000 });
  writeAttentionState('s-2', { state: 'working', reason: 'prompt' }, { now: 2000 });
  const s = readAttentionState('s-2');
  assert.equal(s.state, 'working');
  assert.equal(s.claudePid, 5);
  assert.equal(s.shellPid, 4);
  assert.equal(s.cwd, '/p');
  assert.equal(s.detail, '');
});

test('a write older than the file is dropped (async hook finishing late)', () => {
  writeAttentionState('s-3', { state: 'working', reason: 'prompt' }, { now: 5000 });
  const r = writeAttentionState('s-3', { state: 'needs-you', reason: 'stop' }, { now: 4000 });
  assert.equal(r.written, false);
  assert.equal(readAttentionState('s-3').state, 'working');
});

test('returns the previous state', () => {
  writeAttentionState('s-4', { state: 'working', reason: 'prompt' }, { now: 1 });
  const r = writeAttentionState('s-4', { state: 'done', reason: 'declared' }, { now: 2 });
  assert.equal(r.previous.state, 'working');
});

test('unsafe or empty session ids are refused', () => {
  assert.equal(getAttentionPath('../evil'), null);
  assert.equal(getAttentionPath(''), null);
  assert.equal(writeAttentionState('../evil', { state: 'working' }).written, false);
  assert.equal(readAttentionState('nope-missing'), null);
});

test('notify only on entering needs-you or done', () => {
  const s = (state, reason) => ({ state, reason });
  assert.equal(shouldNotifyTransition(s('working', 'prompt'), s('needs-you', 'stop')), true);
  assert.equal(shouldNotifyTransition(s('working', 'prompt'), s('done', 'declared')), true);
  assert.equal(shouldNotifyTransition(s('working', 'prompt'), s('waiting', 'background')), false);
  assert.equal(shouldNotifyTransition(null, s('needs-you', 'stop')), true);
  assert.equal(shouldNotifyTransition(s('waiting', 'background'), s('needs-you', 'stop')), true);
  assert.equal(shouldNotifyTransition(s('needs-you', 'question'), s('needs-you', 'stop')), true);
});

test('a repeated Stop-derived state (wake-up turns with no prompt between) stays silent', () => {
  const s = (state, reason) => ({ state, reason });
  assert.equal(shouldNotifyTransition(s('needs-you', 'stop'), s('needs-you', 'stop')), false);
  assert.equal(shouldNotifyTransition(s('done', 'declared'), s('done', 'declared')), false);
  assert.equal(shouldNotifyTransition(s('needs-you', 'stop'), s('done', 'declared')), true);
});

test('a new question after the old one was settled is news', () => {
  const asks = (...texts) => ({ openAsk: true, asks: texts.map(text => ({ text, holds: true })) });
  const working = { state: 'working', reason: 'prompt', ...asks('The Pixel?') };
  const next = (...texts) => ({ state: 'needs-you', reason: 'stop', declares: true, ...asks(...texts) });
  assert.equal(shouldNotifyTransition(working, next('The folders?')), true);
  assert.equal(shouldNotifyTransition(working, next('The Pixel?')), false);
  // Still open next to a new one: not told apart from the same question in other words.
  assert.equal(shouldNotifyTransition(working, next('The Pixel?', 'Is the Pixel free?')), false);
  assert.equal(shouldNotifyTransition({ ...working, asks: undefined }, next('The folders?')), false, 'a file from 3.11.4');
});

test('permission and question repeats are left to stage dedup (back-to-back questions must notify)', () => {
  const s = (state, reason) => ({ state, reason });
  assert.equal(shouldNotifyTransition(s('needs-you', 'question'), s('needs-you', 'question')), true);
  assert.equal(shouldNotifyTransition(s('needs-you', 'permission'), s('needs-you', 'permission')), true);
});

test('openAsk and mail stick until a writer sets them again', () => {
  const read = () => readAttentionState('s-sticky');
  writeAttentionState('s-sticky', { state: 'needs-you', reason: 'stop', openAsk: true, mail: [{ id: 'p', to: 'x' }] }, { now: 1 });
  writeAttentionState('s-sticky', { state: 'needs-you', reason: 'permission' }, { now: 2 });
  assert.equal(read().openAsk, true);
  writeAttentionState('s-sticky', { state: 'working', reason: 'prompt', openAsk: false }, { now: 3 });
  assert.equal('openAsk' in read(), false);
  assert.equal(read().mail.length, 1);
  writeAttentionState('s-sticky', { state: 'done', reason: 'declared', mail: [] }, { now: 4 });
  assert.equal('mail' in read(), false);
});

test('a question still open after a wake-up does not notify again', () => {
  const next = { state: 'needs-you', reason: 'stop', openAsk: true, declares: true };
  assert.equal(shouldNotifyTransition({ state: 'working', reason: 'prompt', openAsk: true }, next), false);
  assert.equal(shouldNotifyTransition({ state: 'working', reason: 'prompt' }, next), true);
});

test('without status lines, a finished turn under an open question is news once', () => {
  const working = { state: 'working', reason: 'prompt', openAsk: true };
  const next = { state: 'needs-you', reason: 'stop', openAsk: true };
  assert.equal(shouldNotifyTransition(working, next), true);
  assert.equal(shouldNotifyTransition(working, { ...next, quiet: true }), false, 'its own work goes on');
  assert.equal(shouldNotifyTransition({ ...next, reason: 'undeclared' }, next), false, 'no wake-up in between');
  assert.equal(shouldNotifyTransition({ ...next, reason: 'permission' }, next), true);
});
