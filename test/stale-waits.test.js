require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { writeAttentionState, readAttentionState } = require('../lib/attention-state');
const { staleAt, sweepStaleWaits, STALE_MS } = require('../lib/stale-waits');

const T = Date.parse('2026-12-23T10:00:00Z');
const wait = (id, more) => writeAttentionState(id, { state: 'waiting', reason: 'said', detail: 'Lily', claudePid: 42, ...more }, { now: T });
// What agent-chat says about the sessions a wait names: by default it answers, and nobody is open.
const nobody = async () => ({ open: [], answered: true });
const noAnswer = async () => ({ open: [], answered: false });
const only = (...open) => async (text) => ({ open: open.filter(n => text.includes(n)), answered: true });
const sweep = (now, openPeers = nobody, isAlive = () => true) => sweepStaleWaits({ now, isAlive, openPeers });

test('a wait nothing can end turns to needs-you after two hours, not before', async () => {
  wait('w-1', { staleAt: staleAt(T) });
  assert.deepEqual(await sweep(T + STALE_MS - 1), []);
  assert.deepEqual(await sweep(T + STALE_MS), ['w-1']);
  const s = readAttentionState('w-1');
  assert.deepEqual([s.state, s.reason, s.staleAt, s.claudePid], ['needs-you', 'stale', undefined, 42]);
  assert.match(s.detail, /Lily/);
  assert.deepEqual(await sweep(T + 2 * STALE_MS), [], 'raised once');
});

test('a wait that names a date stays quiet until that day', () => {
  // 2026-12-29: "waiting on v2.0 reaching production (7 January)" was marked after two hours.
  const now = new Date(2026, 11, 29, 13, 0).getTime();
  const until = (text) => { const at = new Date(staleAt(now, text)); return at.getTime() === now + STALE_MS ? 'two hours' : `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()} ${at.getHours()}`; };
  for (const text of ['v2.0 reaching production (7 January)', 'the release, planned 7 Jan', 'the release on January 7th', 'the 2027-01-07 release']) assert.equal(until(text), '2027-1-7 0', text);
  assert.equal(until('the release on 30 December'), '2026-12-30 0');
  // The last of several dates. No date, one that is over, today, or one far away: two hours as before.
  assert.equal(until('the tests on 2 January and the release on 7 January'), '2027-1-7 0');
  for (const text of ['the release', 'an answer to the 3 December mail', 'the 29 December build', 'the 1 June event', 'question 5 may need Lee', '31 February', 'v2.0']) assert.equal(until(text), 'two hours', text);
});

test('what he put off for later comes back after a day, not after two hours', () => {
  const hours = (text) => (Date.parse(staleAt(T, text)) - T) / 3600e3;
  assert.equal(hours('the charger, which you plug in later'), 24);
  assert.equal(hours('the charger'), 2);
  assert.ok(hours('the release on 7 January, its notes later') > 24, 'a date still wins');
});

test('a wait something can end, a closed session and any other state stay as they are', async () => {
  wait('w-2', { reason: 'background' });
  wait('w-3', { staleAt: staleAt(T) });
  writeAttentionState('w-4', { state: 'working', reason: 'prompt', claudePid: 42 }, { now: T });
  assert.deepEqual(await sweep(T + STALE_MS, nobody, () => false), []);
  assert.equal(readAttentionState('w-3').state, 'waiting');
  writeAttentionState('w-3', { state: 'working', reason: 'prompt' }, { now: T + 1 });
  assert.equal(readAttentionState('w-3').staleAt, undefined, 'his prompt drops the limit');
  assert.deepEqual(await sweep(T + STALE_MS), []);
});

test('a wait on an open agent-chat session has no limit until that session closes', async () => {
  wait('w-5', { staleAt: staleAt(T), detail: 'harness-pc and DriveList', peers: ['harness-pc', 'DriveList'] });
  assert.deepEqual(await sweep(T + 5 * STALE_MS, only('harness-pc', 'DriveList')), []);
  assert.deepEqual(await sweep(T + 5 * STALE_MS, only('DriveList')), [], 'one of the two can still answer');
  assert.deepEqual(await sweep(T + 5 * STALE_MS), ['w-5']);
  assert.match(readAttentionState('w-5').detail, /DriveList closed/);
});

test('a reply that lands while the sweep asks agent-chat wins', async () => {
  wait('w-6', { staleAt: staleAt(T), detail: 'DriveList', peers: ['DriveList'] });
  const at = T + 5 * STALE_MS;
  const landing = async () => { writeAttentionState('w-6', { state: 'working', reason: 'prompt' }, { now: at + 1 }); return { open: [], answered: true }; };
  assert.deepEqual(await sweep(at, landing), []);
  assert.equal(readAttentionState('w-6').state, 'working');
});

// ---- the lookup at the Stop can fail (7a87ee6f and 887bafdc, 2026-12-26) ----

const PIXEL = "DriveList's word that the Pixel is ours";

test('a named session the Stop could not look up is looked up again before raising', async () => {
  wait('w-7', { staleAt: staleAt(T), detail: PIXEL });
  assert.deepEqual(await sweep(T + STALE_MS, only('DriveList')), []);
  const s = readAttentionState('w-7');
  assert.deepEqual([s.state, s.detail, s.peers], ['waiting', PIXEL, ['DriveList']]);
  assert.equal(Date.parse(s.updatedAt), T, 'not a new event: a reply being written must not lose to it');
  // From then on it is a wait on an open session, until that one closes.
  assert.deepEqual(await sweep(T + 5 * STALE_MS, only('DriveList')), []);
  assert.deepEqual(await sweep(T + 5 * STALE_MS), ['w-7']);
  assert.match(readAttentionState('w-7').detail, /DriveList closed/);
});

test('agent-chat not answering is no reason to raise, for another two hours', async () => {
  wait('w-8', { staleAt: staleAt(T), detail: PIXEL });
  // The Mac slept: the first look comes ten hours late. The two hours count from there.
  const first = T + 10 * 3600e3;
  assert.deepEqual(await sweep(first, noAnswer), []);
  assert.deepEqual(await sweep(first + STALE_MS - 1, noAnswer), []);
  assert.equal(readAttentionState('w-8').state, 'waiting');
  assert.deepEqual(await sweep(first + STALE_MS, noAnswer), ['w-8']);
  const { detail } = readAttentionState('w-8');
  assert.match(detail, /DriveList/);
  assert.match(detail, /agent-chat didn't answer/);
  assert.doesNotMatch(detail, /nothing can wake it/);
});

test('an answer in between starts the two hours over', async () => {
  wait('w-11', { staleAt: staleAt(T), detail: PIXEL });
  assert.deepEqual(await sweep(T + STALE_MS, noAnswer), []);
  assert.deepEqual(await sweep(T + STALE_MS + 1, only('DriveList')), []);
  assert.deepEqual(await sweep(T + 4 * STALE_MS, noAnswer), []);
  assert.equal(readAttentionState('w-11').state, 'waiting');
  writeAttentionState('w-11', { state: 'working', reason: 'prompt' }, { now: T + 4 * STALE_MS });
});

test('a session the Stop could not look up counts, also beside one it found', async () => {
  // Found DriveList, no answer for TsabukaMenu. DriveList closes, TsabukaMenu is still open.
  wait('w-12', { staleAt: staleAt(T), detail: 'the screens (TsabukaMenu) and the Pixel (DriveList)', peers: ['DriveList'] });
  assert.deepEqual(await sweep(T + STALE_MS, only('TsabukaMenu')), []);
  assert.deepEqual(readAttentionState('w-12').peers, ['TsabukaMenu']);
  assert.deepEqual(await sweep(T + STALE_MS), ['w-12']);
});

test('it still turns to needs-you when the named session closed, or none is named', async () => {
  wait('w-9', { staleAt: staleAt(T), detail: PIXEL });
  wait('w-10', { staleAt: staleAt(T), detail: "Lily's review" });
  assert.deepEqual((await sweep(T + STALE_MS)).sort(), ['w-10', 'w-9']);
  // It says what he can do: "nothing can wake it" alone left him asking why (2027-01-01).
  assert.equal(readAttentionState('w-10').detail, 'still waiting on Lily\'s review, nothing can wake it, write "check" here');
});
