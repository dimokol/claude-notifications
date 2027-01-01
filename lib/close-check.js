// lib/close-check.js — does a session that says it's finished really have
// nothing left? Only runs after a close or done phrase, inside the async Stop
// hook, so it costs no model tokens and blocks nothing.
//
// Why (2026-12-09): he sees "ok to close" while the session still has loose
// ends. The close mark needs the phrase AND this check.
//
// It looks only at what THIS session touched, read from its transcript: files
// it edited, repos it committed in, worktrees it added, PRs it opened. It
// can't see files changed only through shell commands. After a handoff it looks
// only at what the session did since (`since`): the rest is the fresh tab's.
//
// A worktree is its own when git made it while one of its commands ran. Why
// (2026-12-28): folder names in its commands said 17 were, all of other tabs. It is left open
// only with work in it that nothing else has. Why (2026-12-31): a session removes its worktree
// after the user's ok to close, and got the mark for waiting for that ok.
//
// An open PR that the closing reply names isn't forgotten. Why (2026-12-30): a session
// parked two until a release, said so, and still got the mark.

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { execFile } = require('child_process');

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
// A command in the background has its result before git is done.
const LATE_MS = 2000;
// How long a command without a result (interrupted, or still running) may have run.
const NO_RESULT_MS = 10 * 60 * 1000;
const INTERESTING = /"(?:Edit|Write|MultiEdit|NotebookEdit)"|git[^\n]{0,80}\bcommit\b|worktree add|gh pr create|EnterWorktree|"tool_result"/;

function run(cmd, args, timeout) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** What the session did, from its whole transcript, or only from `since` (ms) on. */
async function collect(transcriptPath, since = 0) {
  const did = { files: new Set(), commitDirs: new Set(), worktreeRuns: new Map(), prs: new Set(), startedAt: since ? new Date(since).toISOString() : '' };
  const prCalls = new Set();
  const running = new Set(); // commands that add a worktree, until their result
  const addsWorktree = (id, at) => {
    if (!at || did.worktreeRuns.has(id)) return; // some lines repeat a call without its time
    did.worktreeRuns.set(id, { from: at, to: at + NO_RESULT_MS });
    running.add(id);
  };
  let input;
  try {
    fs.accessSync(transcriptPath, fs.constants.R_OK);
    input = fs.createReadStream(transcriptPath, 'utf8');
  } catch (_) { return did; }
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (!did.startedAt) {
      const m = /"timestamp":"([^"]+)"/.exec(line);
      if (m) did.startedAt = m[1];
    }
    if (!INTERESTING.test(line)) continue;
    if (line.includes('"tool_result"') && !line.includes('"tool_use"') && prCalls.size === 0 && running.size === 0) continue;
    let e;
    try { e = JSON.parse(line); } catch (_) { continue; }
    if (since && !(Date.parse(e && e.timestamp) >= since)) continue;
    const content = e && e.message && e.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b) continue;
      const i = b.input || {};
      if (b.type === 'tool_use' && EDIT_TOOLS.has(b.name)) {
        const f = i.file_path || i.notebook_path;
        if (typeof f === 'string' && path.isAbsolute(f)) did.files.add(f);
      } else if (b.type === 'tool_use' && b.name === 'Bash' && typeof i.command === 'string') {
        const cmd = i.command;
        if (/\bgit\b[^\n;&|]*\bcommit\b/.test(cmd)) {
          if (e.cwd) did.commitDirs.add(e.cwd);
          for (const m of cmd.matchAll(/(?:\bcd|\bgit -C)\s+("[^"]+"|'[^']+'|\S+)/g)) {
            const d = m[1].replace(/^["']|["']$/g, '').replace(/^~(?=\/|$)/, os.homedir());
            if (path.isAbsolute(d)) did.commitDirs.add(d);
          }
        }
        if (/\bgit\b[^\n;&|]*\bworktree add\b/.test(cmd)) addsWorktree(b.id, Date.parse(e.timestamp));
        if (/\bgh pr create\b/.test(cmd)) prCalls.add(b.id);
      } else if (b.type === 'tool_use' && b.name === 'EnterWorktree') {
        addsWorktree(b.id, Date.parse(e.timestamp));
      } else if (b.type === 'tool_result' && prCalls.has(b.tool_use_id)) {
        prCalls.delete(b.tool_use_id);
        const url = PR_URL.exec(JSON.stringify(b.content || ''));
        if (url && !b.is_error) did.prs.add(url[0]);
      }
      if (b.type === 'tool_result' && running.has(b.tool_use_id) && e.timestamp) {
        running.delete(b.tool_use_id);
        did.worktreeRuns.get(b.tool_use_id).to = Date.parse(e.timestamp);
      }
    }
  }
  return did;
}

/** The nearest directory of a path that still exists. */
function existingDir(p) {
  let d = p;
  for (;;) {
    try { if (fs.statSync(d).isDirectory()) return d; } catch (_) {}
    const up = path.dirname(d);
    if (up === d) return d;
    d = up;
  }
}

function real(p) {
  try { return fs.realpathSync(p); } catch (_) { return p; }
}

/** When git made a linked worktree (ms), or 0. It writes `commondir` once, at that
 *  moment; the folder's own creation time isn't kept by every file system. */
function worktreeMadeAt(dir) {
  try {
    const gitDir = /^gitdir: (.*)$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'))[1].trim();
    return fs.statSync(path.join(path.resolve(dir, gitDir), 'commondir')).mtimeMs;
  } catch (_) { return 0; }
}

async function repoOf(dir, git) {
  const out = await git(['-C', existingDir(dir), 'rev-parse', '--show-toplevel']);
  return out ? real(out.trim()) : null;
}

/** What an open PR is waiting on: 'him', or 'other' (review or CI). */
function prWaitsOn(pr) {
  const checks = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
  const failed = checks.some(c => /^(FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED)$/.test(c.conclusion || c.state || ''));
  if (failed || pr.isDraft || pr.reviewDecision === 'CHANGES_REQUESTED') return 'him';
  const pending = checks.some(c => (c.status && c.status !== 'COMPLETED') || c.state === 'PENDING' || c.state === 'EXPECTED');
  return pending || pr.reviewDecision === 'REVIEW_REQUIRED' ? 'other' : 'him';
}

/**
 * @param {{since?: number, reply?: string}} [options] reply: the session's closing reply
 * @returns {Promise<{on: 'him'|'other', detail: string}|null>} what's left, or
 *   null when nothing is. Something for him beats something for others.
 */
async function leftOpen(transcriptPath, { git, gh, since = 0, reply = '' } = {}) {
  const runGit = git || (args => run('git', ['--no-optional-locks', ...args], 5000));
  const runGh = gh || (args => run('gh', args, 8000));
  const did = await collect(transcriptPath, since);
  const mine = [];
  const others = [];
  const reported = new Set(); // repos and worktrees that `mine` names
  const count = out => (out ? out.split('\n').filter(Boolean).length : 0);
  const hasRemote = async dir => !!((await runGit(['-C', dir, 'remote'])) || '').trim();

  // Uncommitted edits. A file that's gone or ignored shows nothing.
  const byRepo = new Map();
  for (const f of did.files) {
    const root = await repoOf(path.dirname(f), runGit);
    if (!root) continue;
    if (!byRepo.has(root)) byRepo.set(root, []);
    byRepo.get(root).push(path.join(real(existingDir(path.dirname(f))), path.basename(f)));
  }
  for (const [root, files] of byRepo) {
    const inside = files.filter(f => f.startsWith(root + path.sep) && fs.existsSync(f));
    if (inside.length === 0) continue;
    const out = await runGit(['-C', root, 'status', '--porcelain', '--untracked-files=all', '--', ...inside]);
    const n = count(out);
    if (n === 0) continue;
    mine.push(`${n} uncommitted file${n > 1 ? 's' : ''} in ${path.basename(root)}`);
    reported.add(root);
  }

  // Commits made since the session started that no remote has.
  const committed = new Set();
  for (const d of did.commitDirs) {
    const root = await repoOf(d, runGit);
    if (root) committed.add(root);
  }
  for (const root of committed) {
    if (!(await hasRemote(root))) continue;
    const out = await runGit(['-C', root, 'log', '--format=%h', ...(did.startedAt ? [`--since=${did.startedAt}`] : []), 'HEAD', '--not', '--remotes']);
    const n = count(out);
    if (n === 0) continue;
    mine.push(`${n} unpushed commit${n > 1 ? 's' : ''} in ${path.basename(root)}`);
    reported.add(root);
  }

  // Worktrees it added that hold work nothing else has. Removing one keeps its branch, but
  // nobody goes back to look for a commit in there.
  if (did.worktreeRuns.size > 0) {
    const seen = new Set(reported);
    const runs = [...did.worktreeRuns.values()];
    for (const root of new Set([...byRepo.keys(), ...committed])) {
      const out = await runGit(['-C', root, 'worktree', 'list', '--porcelain']);
      const [main, ...linked] = (out || '').split(/\n\n/);
      for (const entry of linked) {
        const p = (/^worktree (.*)$/m.exec(entry) || [])[1];
        if (!p || seen.has(real(p))) continue;
        seen.add(real(p));
        const madeAt = worktreeMadeAt(p);
        if (!runs.some(r => r.from <= madeAt && madeAt <= r.to + LATE_MS)) continue;
        const files = count(await runGit(['-C', p, 'status', '--porcelain']));
        const mainHead = /^HEAD (\w+)$/m.exec(main);
        const commits = count(await runGit(['-C', p, 'log', '--format=%h', 'HEAD', '--not', '--remotes', ...(mainHead ? [mainHead[1]] : [])]));
        const has = [];
        if (files > 0) has.push(`${files} uncommitted file${files > 1 ? 's' : ''}`);
        if (commits > 0) has.push(`${commits} ${await hasRemote(p) ? 'unpushed' : 'unmerged'} commit${commits > 1 ? 's' : ''}`);
        if (has.length > 0) mine.push(`worktree ${path.basename(p)} has ${has.join(' and ')}`);
      }
    }
  }

  // PRs it opened that are still open. One we can't look up counts as his, unless the
  // reply names it.
  for (const url of did.prs) {
    const number = url.split('/').pop();
    const label = `PR #${number}`;
    const named = new RegExp(`(#|/pull/)${number}\\b`).test(reply);
    const out = await runGh(['pr', 'view', url, '--json', 'state,isDraft,reviewDecision,statusCheckRollup']);
    let pr = null;
    try { pr = JSON.parse(out); } catch (_) {}
    if (!pr) {
      if (!named) mine.push(`couldn't check ${label}`);
    } else if (pr.state === 'OPEN') {
      if (prWaitsOn(pr) === 'other') others.push(`${label} waits on review or CI`);
      else if (!named) mine.push(`${label} is still open`);
    }
  }

  // An unmerged PR's worktree is expected to stay while others hold the PR.
  if (others.length > 0 && mine.every(m => m.startsWith('worktree '))) return { on: 'other', detail: others.join(', ') };
  if (mine.length > 0) return { on: 'him', detail: [...mine, ...others].join(', ') };
  return null;
}

module.exports = { leftOpen, collect, prWaitsOn };
