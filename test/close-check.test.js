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

test('a worktree it added and left is open, someone else\'s is not', async () => {
  const dir = repo();
  g(dir, 'worktree', 'add', '-q', '../proj-fix', '-b', 'fix');
  assert.deepEqual(await leftOpen(transcript(edit(path.join(dir, 'a.txt')), bash('git worktree add ../proj-fix -b fix', dir)), noGh), { on: 'him', detail: 'worktree proj-fix still there' });
  assert.equal(await leftOpen(transcript(edit(path.join(dir, 'a.txt')), bash('git worktree add ../proj-gone', dir)), noGh), null);
});

test('its PR: merged is closed, under review is someone else\'s, green and open is his', async () => {
  const t = () => transcript(...prEntries('https://github.com/o/r/pull/7'));
  assert.equal(await leftOpen(t(), ghPr({ state: 'MERGED' })), null);
  assert.equal((await leftOpen(t(), ghPr({ state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED' }))).on, 'other');
  assert.equal((await leftOpen(t(), ghPr({ state: 'OPEN', reviewDecision: 'APPROVED' }))).on, 'him');
  assert.deepEqual(await leftOpen(t(), { gh: async () => null }), { on: 'him', detail: 'couldn\'t check PR #7' });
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
