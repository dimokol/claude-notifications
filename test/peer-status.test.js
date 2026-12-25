require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { allGone, openPeersIn } = require('../lib/peer-status');

const says = (rows) => async () => JSON.stringify(rows);

test('gone only when every holder of the name closed', async () => {
  assert.equal(await allGone(['x'], says([{ status: 'closed' }])), true);
  assert.equal(await allGone(['x'], says([{ status: 'closed' }, { status: 'live' }])), false);
  assert.equal(await allGone(['x'], says([])), false);
  assert.equal(await allGone(['x'], async () => { throw new Error('no cli'); }), false);
  assert.equal(await allGone(['x']), false); // no agent-chat in the sandboxed home
});

test('a list is gone when all of it is, and the lookups stop at the first open one', async () => {
  assert.equal(await allGone(['OldTab', 'OldTab'], chat), true);
  const asked = [];
  assert.equal(await allGone(['OldTab', 'DriveList', 'harness-pc'], async (n) => { asked.push(n); return chat(n); }), false);
  assert.deepEqual(asked, ['OldTab', 'DriveList']);
});

// Who agent-chat knows, by the statuses it reports.
const known = { 'harness-pc': 'remote', DriveList: 'joined', OldTab: 'closed' };
const chat = async (name) => JSON.stringify(known[name] ? [{ status: known[name] }] : []);

test('openPeersIn: the open sessions a wait names, here or on the PC', async () => {
  // 2026-12-24 20:44, session 297f65fc: marked after two hours, "nothing can wake it".
  assert.deepEqual(await openPeersIn("the PC update, which needs your go in harness-pc's tab", chat), ['harness-pc']);
  assert.deepEqual(await openPeersIn('DriveList and `harness-pc`, then DriveList again', chat), ['DriveList', 'harness-pc']);
});

test('openPeersIn: closed sessions, strangers and plain words are none', async () => {
  assert.deepEqual(await openPeersIn('OldTab', chat), []);
  assert.deepEqual(await openPeersIn("Lily's review of the last backend commit", chat), []);
  assert.deepEqual(await openPeersIn("the PC's graphics card, for the smoke timings", chat), []);
  assert.deepEqual(await openPeersIn('', chat), []);
  assert.deepEqual(await openPeersIn('harness-pc'), [], 'no agent-chat: the limit stays');
  const asked = [];
  await openPeersIn('the deploy to finish', async (n) => { asked.push(n); return '[]'; });
  assert.deepEqual(asked, [], 'plain lowercase words are not looked up');
});
