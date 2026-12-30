// Sessions that never write a status line: most people's. The two hooks run for
// real in a sandboxed home, and the question is whether a turn ending notifies.
//
// Why (2026-12-30): in the first versions after 3.10.1, a turn that ended next to
// background work was silent although it was the user's move. Claude Code's own idle
// notice came a minute later, and by its docs not at all while an agent runs.
const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { readAttentionState } = require('../lib/attention-state');
const { getLogPath } = require('../lib/attention-log');
const { getSignalPath } = require('../lib/state-paths');

const config = path.join(sandboxHome, '.claude');
fs.mkdirSync(config, { recursive: true });
// Muted: the hook writes the signal file, which it only does when it notifies, and stops there.
fs.writeFileSync(path.join(config, 'claude-notifications-config.json'), JSON.stringify({ muted: true }));

const TASK = '<task-notification>\n<task-id>x</task-id>\n</task-notification>';
const server = { id: 'sh-1', type: 'shell', status: 'running', description: 'Start the dev server', command: 'npm run dev' };
const tests = { id: 'sh-2', type: 'shell', status: 'running', description: 'Run the tests', command: 'npm test' };
const agent = { id: 'ag-1', type: 'subagent', status: 'running', description: 'Review the form', agent_type: 'general-purpose' };

function session(id) {
  const project = path.join(sandboxHome, id);
  fs.mkdirSync(project);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: project, CLAUDE_CONFIG_DIR: config };
  delete env.OCTOSHELL_AGENT;
  delete env.CLAUDE_NOTIFICATIONS_SKIP;
  const file = path.join(project, 't.jsonl');
  const add = (e) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...e }) + '\n');
  const run = (script, input) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', script)], {
      env, encoding: 'utf8', input: JSON.stringify({ session_id: id, transcript_path: file, cwd: project, ...input })
    });
    assert.equal(r.status, 0, r.stderr);
  };
  const prompt = (text, kind = 'human') => {
    run('hook-user-prompt.js', { hook_event_name: 'UserPromptSubmit', prompt: text });
    add({ type: 'user', origin: { kind }, message: { role: 'user', content: text } });
  };
  return {
    prompt,
    wake: () => prompt(TASK, 'task-notification'),
    /** @returns whether the end of this turn notifies */
    stop(text, tasks = []) {
      fs.rmSync(getSignalPath(project), { force: true });
      add({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
      run('hook.js', { hook_event_name: 'Stop', last_assistant_message: text, background_tasks: tasks, session_crons: [] });
      add({ type: 'system', subtype: 'stop_hook_summary' });
      return fs.existsSync(getSignalPath(project));
    },
    state: () => readAttentionState(id)
  };
}

const QUESTION = 'The review agent is still running. Which provider should I use, Auth0 or Clerk?';

// ---- an older question is open ----

test('a finished turn notifies, also when an older question is still open', () => {
  const s = session('ns-1');
  s.prompt('add login');
  assert.equal(s.stop(QUESTION, [agent]), true);
  s.wake();
  assert.equal(s.stop('The review agent finished: the form has two bugs.'), true);
  assert.equal(s.state().openAsk, true, 'the tab keeps its mark');
});

test('a new question notifies, also when an older one is still open', () => {
  const s = session('ns-2');
  s.prompt('add login');
  s.stop(QUESTION, [agent]);
  s.wake();
  assert.equal(s.stop('The form is reviewed. Should I also add a logout button?', [tests]), true);
});

test('a wake-up that only reports progress stays silent under an open question', () => {
  const s = session('ns-3');
  s.prompt('add login');
  s.stop(QUESTION, [agent, tests]);
  s.wake();
  assert.equal(s.stop('The tests pass. The review is still running.', [agent]), false);
});

test('a second stop without a prompt or a wake-up in between is no news', () => {
  const s = session('ns-4');
  s.prompt('add login');
  s.stop('Which provider should I use?');
  assert.equal(s.stop('Added the button.'), false);
});

test('with status lines, an unanswered question still notifies once', () => {
  const s = session('ns-5');
  s.prompt('add login');
  assert.equal(s.stop(`${QUESTION}\n\nStatus: needs you: the provider`, [agent]), true);
  s.wake();
  assert.equal(s.stop('The review agent finished: the form has two bugs.\n\nStatus: done'), false);
});

// ---- a question that isn't at the end ----

test('a question before a closing paragraph notifies next to a running task', () => {
  const s = session('ns-6');
  s.prompt('add a page');
  assert.equal(s.stop('Added the page.\n\nShould I link it in the menu?\n\nThe tests are still running.', [tests]), true);
  assert.equal(s.state().ask, 'Should I link it in the menu?');
});

test('a numbered or labelled question with a remark behind it notifies next to a running task', () => {
  // From real sessions, December 2026: 3.10.1 notified for both.
  for (const [i, text] of [
    'Two questions:\n\n1. Should the cleanup go into PR #7 as well? It\'s a small addition to the hourly job.\n\nThe tests are running.',
    '**Decision for you:** can I merge the fix? It\'s backend-only, and the review is done.\n\nThe tests are running.'
  ].entries()) {
    const s = session(`ns-15${i}`);
    s.prompt('go on');
    assert.equal(s.stop(text, [tests]), true, text);
  }
});

test('what only looks like a question stays silent next to a running task', () => {
  for (const [i, text] of [
    'Why did it fail? The cache was stale.\n\nThe tests are running again.',
    'The dialog now says:\n\n```\nDelete 24 folders?\n```\n\nThe tests are running.',
    'His report asks this:\n\n> Why is it still slow?\n\nThe tests are running.',
    `> ${'He tried it on two machines. '.repeat(8)}Why is it still slow?\n\n${'The tests are running. '.repeat(18)}`, // the 600 characters start inside the quote
    `Should it be fast?\n\n${'That was the question I started from. '.repeat(20)}\n\nThe tests are running.`
  ].entries()) {
    const s = session(`ns-7${i}`);
    s.prompt('go on');
    assert.equal(s.stop(text, [tests]), false, text);
  }
});

// ---- a server that keeps running ----

test('a server from before this turn is no wait', () => {
  const s = session('ns-8');
  s.prompt('start the server');
  assert.equal(s.stop('The server starts.', [server]), false, 'started in this turn: Claude may be waiting for it');
  s.prompt('add a page');
  assert.equal(s.stop('Added the page.', [server]), true);
  s.prompt('and a footer');
  assert.equal(s.stop('Added the footer.', [server]), true);
});

test('work from this turn is a wait, also next to an old server', () => {
  const s = session('ns-9');
  s.prompt('start the server');
  s.stop('The server starts.', [server]);
  s.prompt('test it');
  assert.equal(s.stop('The tests are running.', [server, tests]), false);
  s.wake();
  assert.equal(s.stop('All 12 tests pass.', [server]), true);
});

test('a wake-up does not make this turn\'s other work old', () => {
  const s = session('ns-10');
  s.prompt('test and build it');
  s.stop('Both are running.', [tests, { ...server, id: 'sh-3', command: 'npm run build' }]);
  s.wake();
  assert.equal(s.stop('The tests pass, the build is still running.', [{ ...server, id: 'sh-3', command: 'npm run build' }]), false);
});

test('an agent from before this turn is still a wait: it reports back by itself', () => {
  const s = session('ns-11');
  s.prompt('review it');
  s.stop('The agent started.', [agent]);
  s.prompt('and fix the typo');
  assert.equal(s.stop('Fixed the typo.', [agent]), false);
});

test('with status lines, an old server changes nothing', () => {
  const s = session('ns-12');
  s.prompt('start the server');
  s.stop('It starts.\n\nStatus: waiting on the server', [server]);
  s.prompt('add a page');
  assert.equal(s.stop('Added the page.\n\nStatus: waiting on the review', [server]), false);
  assert.equal(s.state().reason, 'background');
});

// ---- the log ----

test('only sessions with status lines are logged', () => {
  fs.rmSync(getLogPath(), { force: true });
  const plain = session('ns-13');
  plain.prompt('add a page');
  plain.stop('Added the page. Should I link it?');
  assert.equal(fs.existsSync(getLogPath()), false);
  const s = session('ns-14');
  s.prompt('add a page');
  s.stop('Added the page.\n\nStatus: needs you: look at it');
  s.prompt('fine');
  const lines = fs.readFileSync(getLogPath(), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.sessionId, l.to]), [['ns-14', 'needs-you/stop'], ['ns-14', 'working/prompt']]);
});
