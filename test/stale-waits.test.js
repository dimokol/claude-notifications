require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { writeAttentionState, readAttentionState } = require('../lib/attention-state');
const { staleAt, sweepStaleWaits, STALE_MS } = require('../lib/stale-waits');

const T = Date.parse('2026-12-23T10:00:00Z');
const wait = (id, more) => writeAttentionState(id, { state: 'waiting', reason: 'said', detail: 'Lily', claudePid: 42, ...more }, { now: T });
const sweep = (now, isAlive = () => true) => sweepStaleWaits({ now, isAlive });

test('a wait nothing can end turns to needs-you after two hours, not before', () => {
  wait('w-1', { staleAt: staleAt(T) });
  assert.deepEqual(sweep(T + STALE_MS - 1), []);
  assert.deepEqual(sweep(T + STALE_MS), ['w-1']);
  const s = readAttentionState('w-1');
  assert.deepEqual([s.state, s.reason, s.staleAt, s.claudePid], ['needs-you', 'stale', undefined, 42]);
  assert.match(s.detail, /Lily/);
  assert.deepEqual(sweep(T + 2 * STALE_MS), [], 'raised once');
});

test('a wait something can end, a closed session and any other state stay as they are', () => {
  wait('w-2', { reason: 'background' });
  wait('w-3', { staleAt: staleAt(T) });
  writeAttentionState('w-4', { state: 'working', reason: 'prompt', claudePid: 42 }, { now: T });
  assert.deepEqual(sweep(T + STALE_MS, () => false), []);
  assert.equal(readAttentionState('w-3').state, 'waiting');
  writeAttentionState('w-3', { state: 'working', reason: 'prompt' }, { now: T + 1 });
  assert.equal(readAttentionState('w-3').staleAt, undefined, 'his prompt drops the limit');
  assert.deepEqual(sweep(T + STALE_MS), []);
});
