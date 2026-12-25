require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { writeAttentionState, readAttentionState } = require('../lib/attention-state');
const { staleAt, sweepStaleWaits, STALE_MS } = require('../lib/stale-waits');

const T = Date.parse('2026-12-23T10:00:00Z');
const wait = (id, more) => writeAttentionState(id, { state: 'waiting', reason: 'said', detail: 'Lily', claudePid: 42, ...more }, { now: T });
const sweep = (now, isAlive = () => true, areGone = async () => false) => sweepStaleWaits({ now, isAlive, areGone });

test('a wait nothing can end turns to needs-you after two hours, not before', async () => {
  wait('w-1', { staleAt: staleAt(T) });
  assert.deepEqual(await sweep(T + STALE_MS - 1), []);
  assert.deepEqual(await sweep(T + STALE_MS), ['w-1']);
  const s = readAttentionState('w-1');
  assert.deepEqual([s.state, s.reason, s.staleAt, s.claudePid], ['needs-you', 'stale', undefined, 42]);
  assert.match(s.detail, /Lily/);
  assert.deepEqual(await sweep(T + 2 * STALE_MS), [], 'raised once');
});

test('a wait something can end, a closed session and any other state stay as they are', async () => {
  wait('w-2', { reason: 'background' });
  wait('w-3', { staleAt: staleAt(T) });
  writeAttentionState('w-4', { state: 'working', reason: 'prompt', claudePid: 42 }, { now: T });
  assert.deepEqual(await sweep(T + STALE_MS, () => false), []);
  assert.equal(readAttentionState('w-3').state, 'waiting');
  writeAttentionState('w-3', { state: 'working', reason: 'prompt' }, { now: T + 1 });
  assert.equal(readAttentionState('w-3').staleAt, undefined, 'his prompt drops the limit');
  assert.deepEqual(await sweep(T + STALE_MS), []);
});

test('a wait on an open agent-chat session has no limit until that session closes', async () => {
  wait('w-5', { staleAt: staleAt(T), peers: ['harness-pc', 'DriveList'] });
  const closed = new Set();
  const areGone = async (names) => names.every(n => closed.has(n));
  assert.deepEqual(await sweep(T + 5 * STALE_MS, undefined, areGone), []);
  closed.add('harness-pc');
  assert.deepEqual(await sweep(T + 5 * STALE_MS, undefined, areGone), [], 'one of the two can still answer');
  closed.add('DriveList');
  assert.deepEqual(await sweep(T + 5 * STALE_MS, undefined, areGone), ['w-5']);
  assert.match(readAttentionState('w-5').detail, /harness-pc and DriveList closed/);
});

test('a reply that lands while the sweep asks agent-chat wins', async () => {
  wait('w-6', { staleAt: staleAt(T), peers: ['DriveList'] });
  const at = T + 5 * STALE_MS;
  const areGone = async () => { writeAttentionState('w-6', { state: 'working', reason: 'prompt' }, { now: at + 1 }); return true; };
  assert.deepEqual(await sweep(at, undefined, areGone), []);
  assert.equal(readAttentionState('w-6').state, 'working');
});
