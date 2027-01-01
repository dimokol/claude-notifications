const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { leftOpen, prWaitsOn } = require('../lib/close-check');

let n = 0;
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' }).toString();
function repo() {
  const base = fs.mkdtempSync(path.join(sandboxHome, 'cc-'));
  const remote = path.join(base, 'remote.git');
  const dir = path.join(base, 'proj');
  g(base, 'init', '-q', '--bare', remote);
  g(base, 'init', '-q', '-b', 'main', dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), '1');
  g(dir, 'add', '.'); g(dir, 'commit', '-qm', 'init');
  g(dir, 'remote', 'add', 'origin', remote); g(dir, 'push', '-qu', 'origin', 'main');
  return dir;
}
const use = (name, input, id = 'u' + (++n)) => ({ type: 'assistant', timestamp: '2020-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', id, name, input }] } });
const edit = (f) => use('Edit', { file_path: f });
const bash = (command, cwd) => ({ ...use('Bash', { command }), cwd });
const prEntries = (url) => [use('Bash', { command: 'gh pr create --fill' }, 'pr1'), { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'pr1', content: url + '\n' }] } }];
function transcript(...entries) {
  const f = path.join(fs.mkdtempSync(path.join(sandboxHome, 'tr-')), 't.jsonl');
  fs.writeFileSync(f, entries.map(e => JSON.stringify(e)).join('\n'));
  return f;
}
const noGh = { gh: async () => { throw new Error('gh must not run'); } };
const ghPr = (pr) => ({ gh: async () => JSON.stringify(pr) });

test('nothing touched, or everything pushed, leaves nothing open', async () => {
  const dir = repo();
  assert.equal(await leftOpen(transcript(), noGh), null);
  assert.equal(await leftOpen(transcript(edit(path.join(dir, 'a.txt')), bash('git commit -m x', dir)), noGh), null);
  assert.equal(await leftOpen('/nope.jsonl', noGh), null);
});

test('an uncommitted edit of this session is open; another session\'s dirty file is not', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'theirs.txt'), 'x');
  assert.equal(await leftOpen(transcript(edit(path.join(dir, 'a.txt'))), noGh), null);
  fs.writeFileSync(path.join(dir, 'a.txt'), '2');
  assert.deepEqual(await leftOpen(transcript(edit(path.join(dir, 'a.txt'))), noGh), { on: 'him', detail: '1 uncommitted file in proj' });
});

test('ignored files and files outside a repo are not open', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, '.gitignore'), '.scratch\n'); g(dir, 'add', '.'); g(dir, 'commit', '-qm', 'i'); g(dir, 'push', '-q');
  fs.mkdirSync(path.join(dir, '.scratch')); fs.writeFileSync(path.join(dir, '.scratch', 'x'), '1');
  const loose = path.join(sandboxHome, 'loose.md'); fs.writeFileSync(loose, 'x');
  assert.equal(await leftOpen(transcript(edit(path.join(dir, '.scratch', 'x')), edit(loose)), noGh), null);
});

test('an unpushed commit is open only for a session that committed there', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), '3'); g(dir, 'commit', '-qam', 'local');
  assert.deepEqual(await leftOpen(transcript(bash('cd x && git commit -m y', dir)), noGh), { on: 'him', detail: '1 unpushed commit in proj' });
  assert.equal(await leftOpen(transcript(edit(path.join(dir, 'a.txt'))), noGh), null);
});

// A command with the time it ran: `ago` ms before now, for `took` ms. Worktrees in these tests are made now.
// It started half a minute ago: on a busy machine git alone can take seconds.
const ranBash = (command, cwd, ago = 30000, took = 60000) => {
  const id = 'u' + (++n);
  const at = (ms) => new Date(Date.now() - ago + ms).toISOString();
  return [{ ...use('Bash', { command }, id), cwd, timestamp: at(0) },
    { type: 'user', timestamp: at(took), message: { content: [{ type: 'tool_result', tool_use_id: id, content: '' }] } }];
};
const HOUR = 3600e3;

test('a worktree with work in it is open, also when a variable names it', async () => {
  const dir = repo();
  const wt = path.join(dir, '../proj-fix');
  g(dir, 'worktree', 'add', '-q', '../proj-fix', '-b', 'fix');
  fs.writeFileSync(path.join(wt, 'b.txt'), '1');
  const left = { on: 'him', detail: 'worktree proj-fix has 1 uncommitted file' };
  const mine = edit(path.join(dir, 'a.txt'));
  assert.deepEqual(await leftOpen(transcript(mine, ...ranBash('git worktree add ../proj-fix -b fix', dir)), noGh), left);
  assert.deepEqual(await leftOpen(transcript(mine, ...ranBash('git worktree add "$W" -b fix', dir)), noGh), left);
  assert.deepEqual(await leftOpen(transcript(mine, ranBash('git worktree add ../proj-fix', dir)[0]), noGh), left, 'a command without a result yet');
  // Named once when the session edited the file itself.
  assert.deepEqual(await leftOpen(transcript(edit(path.join(wt, 'b.txt')), ...ranBash('git worktree add ../proj-fix -b fix', dir)), noGh),
    { on: 'him', detail: '1 uncommitted file in proj-fix' });
  g(wt, 'add', '.'); g(wt, 'commit', '-qm', 'b');
  assert.deepEqual(await leftOpen(transcript(mine, ...ranBash('git worktree add ../proj-fix -b fix', dir)), noGh), { on: 'him', detail: 'worktree proj-fix has 1 unpushed commit' });
  assert.deepEqual(await leftOpen(transcript(mine, bash('git commit -m b', wt), ...ranBash('git worktree add ../proj-fix -b fix', dir)), noGh),
    { on: 'him', detail: '1 unpushed commit in proj-fix' });
  g(dir, 'worktree', 'remove', '../proj-fix');
  assert.equal(await leftOpen(transcript(mine, ...ranBash('git worktree add ../proj-fix -b fix', dir)), noGh), null);
});

test('a worktree with nothing to lose is not open', async () => {
  // 04796999, 2026-12-31: "Reply ok and I'll close this session", with its worktree still there
  // to remove after that ok. All of it was pushed, and the tab was marked "needs you".
  const dir = repo();
  const wt = path.join(dir, '../proj-fix');
  g(dir, 'worktree', 'add', '-q', '../proj-fix', '-b', 'fix');
  const t = () => transcript(edit(path.join(wt, 'a.txt')), bash('git commit -m y', wt), ...ranBash('git worktree add ../proj-fix -b fix', dir));
  assert.equal(await leftOpen(t(), noGh), null, 'nothing done in it');
  fs.writeFileSync(path.join(wt, 'a.txt'), '2'); g(wt, 'commit', '-qam', 'y'); g(wt, 'push', '-qu', 'origin', 'fix');
  assert.equal(await leftOpen(t(), noGh), null, 'pushed');
  // Without a remote: what the main checkout has too isn't lost.
  g(dir, 'merge', '-q', 'fix'); g(dir, 'remote', 'remove', 'origin');
  assert.equal(await leftOpen(t(), noGh), null, 'merged, no remote');
  fs.writeFileSync(path.join(wt, 'a.txt'), '3'); g(wt, 'commit', '-qam', 'z');
  assert.deepEqual(await leftOpen(t(), noGh), { on: 'him', detail: 'worktree proj-fix has 1 unmerged commit' });
});

test('a worktree another session made is not its own, whatever its commands mention', async () => {
  // 6ca8ee23, 2026-12-28 14:56: a done tab was marked for 17 worktrees. Its commands named
  // the folders of other tabs, next to a "git worktree add" of a copy it had removed.
  const dir = repo();
  g(dir, 'worktree', 'add', '-q', '../wt-orders', '-b', 'orders');
  const mine = edit(path.join(dir, 'a.txt'));
  const cmd = `cd ${path.dirname(dir)}/wt-orders && git worktree add -q --detach /tmp/sync orders`;
  assert.equal(await leftOpen(transcript(mine, ...ranBash(cmd, dir, 2 * HOUR)), noGh), null, 'made after its command ended');
  assert.equal(await leftOpen(transcript(mine, ...ranBash(cmd, dir, -HOUR)), noGh), null, 'made before its command started');
  assert.equal(await leftOpen(transcript(mine, ...ranBash('ls ../wt-orders', dir)), noGh), null, 'a command that adds no worktree');
});

test('its PR: merged is closed, under review is someone else\'s, green and open is his', async () => {
  const t = () => transcript(...prEntries('https://github.com/o/r/pull/7'));
  assert.equal(await leftOpen(t(), ghPr({ state: 'MERGED' })), null);
  assert.equal((await leftOpen(t(), ghPr({ state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED' }))).on, 'other');
  assert.equal((await leftOpen(t(), ghPr({ state: 'OPEN', reviewDecision: 'APPROVED' }))).on, 'him');
  assert.deepEqual(await leftOpen(t(), { gh: async () => null }), { on: 'him', detail: 'couldn\'t check PR #7' });
});

test('a PR the closing reply names is not forgotten', async () => {
  // 2026-12-30: two PRs parked until a release, both named in the reply, "Status: done".
  const url = 'https://github.com/o/r/pull/7';
  const t = transcript(...prEntries(url));
  const open = ghPr({ state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', statusCheckRollup: [] });
  const left = { on: 'him', detail: 'PR #7 is still open' };
  assert.equal(await leftOpen(t, { ...open, reply: `Left for after the release: merging ${url}.\n\nStatus: done` }), null);
  assert.equal(await leftOpen(t, { ...open, reply: 'PR #7 waits for the release.\n\nStatus: done' }), null);
  assert.equal(await leftOpen(t, { gh: async () => null, reply: 'PR #7 waits for the release.' }), null);
  // Not named, or another number.
  assert.deepEqual(await leftOpen(t, { ...open, reply: 'All finished.\n\nStatus: done' }), left);
  assert.deepEqual(await leftOpen(t, { ...open, reply: 'PR #70 and issue 7 are closed. https://github.com/o/r/pull/71' }), left);
  // One of two.
  const both = transcript(...prEntries(url), ...prEntries('https://github.com/o/r/pull/8'));
  assert.deepEqual(await leftOpen(both, { ...open, reply: 'PR #7 waits for the release.' }), { on: 'him', detail: 'PR #8 is still open' });
  // What isn't pushed yet is lost with the tab, named or not.
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), '2');
  assert.deepEqual(await leftOpen(transcript(edit(path.join(dir, 'a.txt')), ...prEntries(url)), { ...open, reply: 'PR #7 waits for the release, a.txt is not committed.' }),
    { on: 'him', detail: '1 uncommitted file in proj' });
});

test('prWaitsOn: CI running is someone else, CI failing or changes requested is his', () => {
  assert.equal(prWaitsOn({ statusCheckRollup: [{ status: 'IN_PROGRESS' }] }), 'other');
  assert.equal(prWaitsOn({ statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }], reviewDecision: 'REVIEW_REQUIRED' }), 'him');
  assert.equal(prWaitsOn({ reviewDecision: 'CHANGES_REQUESTED' }), 'him');
});

test('work from before a handoff belongs to the fresh tab, work after it still counts', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), '4'); g(dir, 'commit', '-qam', 'local');
  g(dir, 'worktree', 'add', '-q', '../proj--wt-x');
  fs.writeFileSync(path.join(dir, 'a.txt'), '5');
  const all = [edit(path.join(dir, 'a.txt')), bash('git commit -m y', dir), bash('git worktree add ../proj--wt-x', dir), ...prEntries('https://github.com/o/r/pull/7')];
  const openPr = ghPr({ state: 'OPEN' });
  assert.equal((await leftOpen(transcript(...all), openPr)).on, 'him', 'without a handoff all of it is open');
  const handoff = Date.parse('2020-01-01T00:00:01Z');
  assert.equal(await leftOpen(transcript(...all), { ...openPr, since: handoff }), null);
  const later = { ...edit(path.join(dir, 'a.txt')), timestamp: '2020-01-01T00:00:02Z' };
  assert.deepEqual(await leftOpen(transcript(...all, later), { ...openPr, since: handoff }), { on: 'him', detail: '1 uncommitted file in proj' });
});
