// The user complains about a tab mark, and the prompt hook saves the case. Both cases here
// are from 2026-12-30, in other words.
const { sandboxHome } = require('./helpers');
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { isComplaint, replayCase, readCases, getCasesDir } = require('../lib/mark-case');
const { getAttentionDir } = require('../lib/attention-state');
const { removeLog } = require('../lib/attention-log');

const project = path.join(sandboxHome, 'project');
const config = path.join(sandboxHome, '.claude');
const markers = path.join(config, 'sessions');
fs.mkdirSync(path.join(project, '.vscode'), { recursive: true });
fs.mkdirSync(markers, { recursive: true });
fs.writeFileSync(path.join(config, 'claude-notifications-config.json'), JSON.stringify({ muted: true }));
beforeEach(() => {
  fs.rmSync(getAttentionDir(), { recursive: true, force: true });
  for (const f of fs.readdirSync(markers)) fs.rmSync(path.join(markers, f));
});

const env = { ...process.env, CLAUDE_PROJECT_DIR: project, CLAUDE_CONFIG_DIR: config };
delete env.OCTOSHELL_AGENT;
delete env.CLAUDE_NOTIFICATIONS_SKIP;

let tabs = 0;
/** One open tab. early: Claude Code wrote his prompt to the transcript before the hook ran. */
function tab(title, { early = false } = {}) {
  const id = `case-${++tabs}`;
  fs.writeFileSync(path.join(markers, `${id}.json`), JSON.stringify({ pid: process.pid, sessionId: id, name: title }));
  const file = path.join(sandboxHome, `${id}.jsonl`);
  const add = (e) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...e }) + '\n');
  add({ type: 'custom-title', customTitle: title });
  const run = (script, input) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', script)], {
      env, encoding: 'utf8', input: JSON.stringify({ session_id: id, transcript_path: file, cwd: project, ...input })
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  return {
    id, add,
    hears(text, kind = 'human') {
      const entry = { type: 'user', origin: { kind }, message: { role: 'user', content: text } };
      if (early) add(entry);
      const out = run('hook-user-prompt.js', { hook_event_name: 'UserPromptSubmit', prompt: text });
      if (!early) add(entry);
      return out;
    },
    replies(text, tasks = []) {
      add({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
      run('hook.js', { hook_event_name: 'Stop', last_assistant_message: text, background_tasks: tasks, session_crons: [] });
      add({ type: 'system', subtype: 'stop_hook_summary' });
    }
  };
}

const NEXT_STEP = `Steps 1 and 2 are live. Nothing here needs you right now. Next in the plan is step 3, changing a date from the calendar. Say go when you want me to start it.

Status: needs you: go for step 3 (date changes), whenever you want it`;
const WHY = 'You say nothing needs me right now but it still has the need you status on the status line and also the exclamation mark on the tabs. Why is that?';
const CLOSE = `Nothing else is open here. Reply ok and I'll close this session.

Status: needs you: ok to close this tab`;
const IS_DONE = 'This terminal is marked as "needs you" with the open question that is ok to close the tab. This is a done, so please improve this.';

// ---- what counts as a complaint ----

test('complaints about a mark are recognised', () => {
  for (const said of [
    WHY, IS_DONE,
    'why is there a needs you here?',
    'so why do we still have the ! sign???',
    'where am I needed here? it says needs you on the status but you\'re just waiting on the list',
    'this session shouldn\'t have kept the \u201cneeds you\u201d',
    'another example of a wrong mark, this session had the ! instead of x',
    'why didn\'t this session get an x mark??',
    'why is this tab both done and also having questions I can jump to?',
    'I took the photo, why needs me?',
    `why is there here a needs you? I don't see anything needing me!!\n\n${'And a long brief. '.repeat(200)}`
  ]) assert.ok(isComplaint(said), said);
});

test('other messages are not', () => {
  for (const said of [
    '', 'rec all!', 'yes, merge it',
    'does anything else need me or am I good to go to sleep?',
    'why is the icon in the menu so small? the text covers it',
    'end your reply with "Status: needs you"',
    'the tire marks are still wrong',
    'send me a notification when there is a need you',
    `${'A long brief. '.repeat(200)} Why does it say needs you?`
  ]) assert.ok(!isComplaint(said), said);
});

// ---- what the hook saves ----

test('a complaint saves the mark, the reply and his words, and prints nothing', () => {
  const t = tab('Calendar plan');
  const other = tab('Second tab');
  other.hears('go');
  other.replies('Waiting.\n\nStatus: waiting on the build');
  t.hears('go for step 2');
  t.replies(NEXT_STEP);
  assert.equal(t.hears(WHY), '');
  const [c, ...rest] = readCases();
  assert.deepEqual(rest, []);
  assert.equal(c.said, WHY);
  assert.equal(c.sessionId, t.id);
  assert.equal(c.title, 'Calendar plan');
  assert.equal(c.mark.state, 'needs-you');
  assert.equal(c.mark.detail, 'go for step 3 (date changes), whenever you want it');
  assert.equal(c.reply, NEXT_STEP);
  assert.equal(c.want, null);
  // He may mean another tab, on a screenshot.
  assert.deepEqual(c.tabs, [{ id: other.id, title: 'Second tab', state: 'waiting', reason: 'said', detail: 'the build' }]);
});

test('the reply is found when his message is in the transcript already', () => {
  const t = tab('Calendar plan', { early: true });
  t.hears('go for step 2');
  t.replies(NEXT_STEP);
  t.hears(WHY);
  assert.equal(readCases()[0].reply, NEXT_STEP);
});

test('nothing is saved without a complaint, from a peer, or without status lines', () => {
  const t = tab('Calendar plan');
  t.hears('go for step 2');
  t.replies(NEXT_STEP);
  t.hears(`Another Claude session sent a message: ${WHY}`, 'peer');
  t.hears('go');
  const plain = tab('No status lines');
  plain.hears('go');
  plain.replies('All done.');
  plain.hears(WHY);
  assert.deepEqual(readCases().map(c => c.title), []);
});

test('uninstalling deletes the cases', () => {
  const t = tab('Calendar plan');
  t.hears('go');
  t.replies(NEXT_STEP);
  t.hears(WHY);
  assert.equal(readCases().length, 1);
  removeLog();
  assert.equal(fs.existsSync(getCasesDir()), false);
});

// ---- a saved case is a test for the next version ----

test('a case replays: still wrong until the mark changes', () => {
  const t = tab('Calendar plan');
  t.hears('go for step 2');
  t.replies(NEXT_STEP);
  t.hears(WHY);
  const [c] = readCases();
  assert.deepEqual(replayCase(c), { now: 'needs-you', result: 'open' }); // nobody said yet what it should be
  assert.deepEqual(replayCase({ ...c, want: 'done' }), { now: 'needs-you', result: 'wrong' });
  assert.deepEqual(replayCase({ ...c, want: 'needs-you' }), { now: 'needs-you', result: 'right' });
});

test('a case from an older version is right once a fix holds', () => {
  const t = tab('Voices');
  t.hears('go');
  t.replies(CLOSE);
  t.hears(IS_DONE);
  const [c] = readCases();
  assert.equal(c.mark.state, 'done'); // 3.15.0 reads it as done; 3.14.2 marked it
  const old = { ...c, mark: { ...c.mark, state: 'needs-you', reason: 'stop' }, want: 'done' };
  assert.deepEqual(replayCase(old), { now: 'done', result: 'right' });
});

test('what was open before and what still ran count in the replay', () => {
  const t = tab('Build');
  t.hears('go');
  t.replies('1. **Ship it?** I recommend yes.\n\nStatus: needs you: ship it');
  t.hears('Task finished', 'task-notification');
  t.replies('The build is through.\n\nStatus: done');
  t.hears('why is there still a needs you here?');
  assert.deepEqual(replayCase({ ...readCases()[0], want: 'needs-you' }), { now: 'needs-you', result: 'right' });

  const w = tab('Watch');
  w.hears('go');
  w.replies('Started.\n\nStatus: done', [{ id: 'b1', type: 'shell', description: 'the watcher' }]);
  w.hears('why no x mark? this tab is done');
  const c = readCases().find(c => c.title === 'Watch');
  assert.equal(c.mark.reason, 'background');
  assert.deepEqual(replayCase({ ...c, want: 'done' }), { now: 'waiting', result: 'wrong' });
});

test('a mark that came from outside the reply is not replayed', () => {
  const c = { said: 'why?', want: 'done', reply: 'Done.\n\nStatus: done', entries: [], mark: { state: 'needs-you', reason: 'left-open', declares: true } };
  assert.deepEqual(replayCase(c), { now: null, result: 'by hand' });
});

test('a case keeps no tool output', () => {
  const t = tab('Calendar plan');
  t.hears('go');
  t.add({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/p/.env' } }] } });
  t.add({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'TOKEN=abc' }] } });
  t.replies(NEXT_STEP);
  t.hears(WHY);
  const [file] = fs.readdirSync(getCasesDir());
  assert.doesNotMatch(fs.readFileSync(path.join(getCasesDir(), file), 'utf8'), /TOKEN|\.env/);
});
