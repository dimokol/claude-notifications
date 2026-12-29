const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { allGone, chatPaths, openPeersIn } = require('../lib/peer-status');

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
  assert.deepEqual(await openPeersIn("the PC update, which needs your go in harness-pc's tab", chat), { open: ['harness-pc'], answered: true });
  assert.deepEqual(await openPeersIn('DriveList and `harness-pc`, then DriveList again', chat), { open: ['DriveList', 'harness-pc'], answered: true });
});

test('openPeersIn: closed sessions, strangers and plain words are none', async () => {
  const none = { open: [], answered: true };
  assert.deepEqual(await openPeersIn('OldTab', chat), none);
  assert.deepEqual(await openPeersIn("Lily's review of the last backend commit", chat), none);
  assert.deepEqual(await openPeersIn("the PC's graphics card, for the smoke timings", chat), none);
  assert.deepEqual(await openPeersIn('', chat), none);
  assert.deepEqual(await openPeersIn('harness-pc'), none, 'no agent-chat on this machine: the limit stays');
  const asked = [];
  await openPeersIn('the deploy to finish', async (n) => { asked.push(n); return '[]'; });
  assert.deepEqual(asked, [], 'plain lowercase words are not looked up');
});

test('openPeersIn: a lookup that fails is not "nobody is open"', async () => {
  // 7a87ee6f, 2026-12-26 05:46: DriveList was open, and the wait was recorded without it.
  for (const fails of [async () => '', async () => { throw new Error('timeout'); }, async () => 'not json']) {
    assert.deepEqual(await openPeersIn("DriveList's word that the Pixel is ours", fails), { open: [], answered: false });
  }
  const half = async (n) => (n === 'TsabukaMenu' ? '' : chat(n));
  assert.deepEqual(await openPeersIn('the screens (TsabukaMenu) and the Pixel (DriveList)', half), { open: ['DriveList'], answered: false });
});

test('openPeersIn: a quoted tab title counts while that tab is open', async () => {
  // d9d51de6 and fa69cd12, 2026-12-28: marked "nothing can wake it" after two hours, with the
  // coordinator's tab open. Claude Code keeps each open session's title in <config dir>/sessions.
  const tab = (dir, pid, name) => {
    fs.mkdirSync(path.join(sandboxHome, dir, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(sandboxHome, dir, 'sessions', `${pid}.json`), JSON.stringify({ pid, name }));
  };
  tab('.claude-2', process.pid, 'Acme build coordinator');
  tab('.claude', 99999999, 'Old lane');
  fs.writeFileSync(path.join(sandboxHome, '.claude', 'sessions', 'half.json'), '{"pid":');
  const open = { open: ['Acme build coordinator'], answered: true };
  assert.deepEqual(await openPeersIn('the "Acme build coordinator" tab (commit, push and Lily\'s re-review)', chat), open);
  assert.deepEqual(await openPeersIn('the \u201cacme build coordinator\u201d tab to say your meeting is over', chat), open);
  assert.deepEqual(await openPeersIn('the "Acme build coordinator" tab', async () => ''), { ...open, answered: false }, 'agent-chat is down, the tab is still open');
  const none = { open: [], answered: true };
  assert.deepEqual(await openPeersIn('the "Old lane" tab', chat), none, 'its process is gone');
  assert.deepEqual(await openPeersIn('the review of "Take me there"', chat), none);
  assert.deepEqual(await openPeersIn("Lily's review", chat), none);
});

test('agent-chat is found where its installer puts it, on Windows too', async () => {
  // 499dcb3a, 2026-12-29 03:51, Windows: "still waiting on PCDesk's tests of the joined build,
  // nothing can wake it", with PCDesk open. The program is in %LOCALAPPDATA% there, the state on
  // another drive, and only Claude's settings say which.
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const state = path.join(sandboxHome, 'other-drive', 'state');
  const settings = path.join(sandboxHome, '.claude-dimo', 'settings.json');
  write(settings, JSON.stringify({ env: { AGENT_CHAT_STATE_ROOT: state } }));
  assert.deepEqual(chatPaths(true), { state, release: path.join(sandboxHome, 'AppData', 'Local', 'agent-chat', 'release-root') });
  assert.deepEqual(chatPaths(false), { state, release: path.join(state, 'release-root') });
  // A stand-in for the CLI: it knows PCDesk, and only with the right state folder.
  const { release } = chatPaths();
  write(path.join(release, 'current.json'), JSON.stringify({ current: { id: 'r1' } }));
  write(path.join(release, 'releases', 'r1', 'chat-cli.mjs'), `const ok = process.env.AGENT_CHAT_STATE_ROOT === ${JSON.stringify(state)} && process.argv[3] === 'PCDesk'
console.log(JSON.stringify(ok ? [{ status: 'joined' }] : []))`);
  try {
    assert.deepEqual(await openPeersIn("PCDesk's tests of the joined build"), { open: ['PCDesk'], answered: true });
    fs.rmSync(release, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    assert.deepEqual(await openPeersIn('PCDesk'), { open: [], answered: false }, 'it is here, its program was not found');
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(settings);
  }
  assert.equal(chatPaths(true).state, path.join(sandboxHome, '.local', 'state', 'agent-chat'), 'nothing set: the default');
});
