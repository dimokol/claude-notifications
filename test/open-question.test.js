// The two hooks run for real, in a sandboxed home: a question outlives the
// wake-ups until he replies or the session says what became of it, and the
// session is told how to say so when it wakes up.
const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getAttentionPath, readAttentionState } = require('../lib/attention-state');

const project = path.join(sandboxHome, 'project');
fs.mkdirSync(path.join(project, '.vscode'), { recursive: true });
fs.mkdirSync(path.join(sandboxHome, '.claude'), { recursive: true });
fs.writeFileSync(path.join(sandboxHome, '.claude', 'claude-notifications-config.json'), JSON.stringify({ muted: true }));

const env = { ...process.env, CLAUDE_PROJECT_DIR: project, CLAUDE_CONFIG_DIR: path.join(sandboxHome, '.claude') };
delete env.OCTOSHELL_AGENT;
delete env.CLAUDE_NOTIFICATIONS_SKIP;

const TASK = '<task-notification>\n<task-id>x</task-id>\n</task-notification>';
const PEER = 'AGENT CHAT INBOX NOTIFICATION. One new message.';

/** One session with a transcript both hooks see. */
function session(id) {
  const file = path.join(sandboxHome, `${id}.jsonl`);
  const add = (e) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...e }) + '\n');
  const run = (script, input) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', script)], {
      env, encoding: 'utf8', input: JSON.stringify({ session_id: id, transcript_path: file, cwd: project, ...input })
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  return {
    /** @returns what the hook adds to the session's context */
    prompt(text, kind = 'human') {
      const out = run('hook-user-prompt.js', { hook_event_name: 'UserPromptSubmit', prompt: text });
      add({ type: 'user', origin: { kind }, message: { role: 'user', content: text } });
      return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
    },
    reply(text) {
      add({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
      run('hook.js', { hook_event_name: 'Stop', last_assistant_message: text, background_tasks: [{ description: 'tests' }], session_crons: [] });
      add({ type: 'system', subtype: 'stop_hook_summary' });
      return readAttentionState(id);
    },
    add,
    state: () => readAttentionState(id)
  };
}

test('a wake-up under an open question tells the session how to take it back', () => {
  const s = session('oq-1');
  assert.equal(s.prompt('check the phone'), '');
  assert.equal(s.reply('Are you using the Pixel at the moment?\n\nStatus: needs you').state, 'needs-you');

  const told = s.prompt(TASK, 'task-notification');
  assert.match(told, /Are you using the Pixel at the moment\?/);
  assert.match(told, /Settled:/);
  assert.match(told, /Can wait:/);
  // Terminal Resume keeps the mark while it works.
  assert.deepEqual([s.state().state, s.state().openAsk], ['working', true]);

  // A second wake-up before the reply still knows the question.
  assert.match(s.prompt(PEER, 'peer'), /Are you using the Pixel at the moment\?/);

  const kept = s.reply('TestsLane tries again.\n\nStatus: waiting on TestsLane');
  assert.deepEqual([kept.state, kept.openAsk], ['needs-you', true]);
  s.prompt(TASK, 'task-notification');
  const cleared = s.reply('It was our own script.\n\nSettled: are you using the Pixel?\nStatus: waiting on TestsLane');
  assert.deepEqual([cleared.state, cleared.openAsk, cleared.ask], ['waiting', undefined, undefined]);
  assert.equal(s.prompt(TASK, 'task-notification'), '', 'nothing left to say');
});

test('no reminder when there is no mark to take off', () => {
  const s = session('oq-2');
  s.prompt('build it');
  // Open, but it holds nothing up: no mark, and it stays in the file for the button.
  const w = s.reply('Keep the soft version? I recommend yes.\n\nStatus: waiting on the tests');
  assert.deepEqual([w.state, w.openAsk, w.ask], ['waiting', undefined, 'Keep the soft version? I recommend yes.']);
  assert.equal(s.prompt(TASK, 'task-notification'), '');
  assert.equal(s.state().ask, 'Keep the soft version? I recommend yes.', 'kept while it works');
});

test('his own reply prints nothing and closes the question', () => {
  const s = session('oq-3');
  s.prompt('build it');
  s.reply('Shall I push?\n\nStatus: needs you');
  assert.equal(s.prompt('yes'), '');
  assert.deepEqual([s.state().openAsk, s.state().ask], [undefined, undefined]);
});

test('a session that never wrote a status line is not told about them', () => {
  const s = session('oq-4');
  s.prompt('build it');
  assert.equal(s.reply('Shall I push?').state, 'needs-you');
  assert.equal(s.prompt(TASK, 'task-notification'), '');
});

test('the reminder names every question that holds the session up', () => {
  const s = session('oq-5');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  s.prompt(TASK, 'task-notification');
  s.reply('May I delete the 24 folders?\n\nStatus: needs you');
  const told = s.prompt(TASK, 'task-notification');
  assert.match(told, /Are you using the Pixel\?/);
  assert.match(told, /May I delete the 24 folders\?/);
  assert.match(told, /all of them/);
});

test('a wake-up that beats the Stop hook goes by the reply itself', () => {
  const s = session('oq-6');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  s.prompt(TASK, 'task-notification');
  // The reply is in the transcript, its Stop hook is still asking agent-chat.
  s.add({ type: 'assistant', message: { content: [{ type: 'text', text: 'Our own script.\n\nSettled: the Pixel\nStatus: waiting on TestsLane' }] } });
  assert.equal(s.prompt(TASK, 'task-notification'), '', 'just settled');
  assert.deepEqual([s.state().openAsk, s.state().asks], [undefined, undefined]);
});

test('a question that can wait stays in the file when the wake-up beats the Stop hook', () => {
  const s = session('oq-7');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  s.prompt(TASK, 'task-notification');
  s.add({ type: 'assistant', message: { content: [{ type: 'text', text: 'On it.\n\nCan wait: the Pixel\nStatus: waiting on TestsLane' }] } });
  assert.equal(s.prompt(TASK, 'task-notification'), '');
  assert.deepEqual([s.state().openAsk, s.state().ask], [undefined, 'Are you using the Pixel?']);
});

test('a state file from 3.11.4 keeps its question', () => {
  const s = session('oq-8');
  s.prompt('build it');
  s.reply('Shall I push?\n\nStatus: needs you');
  const file = getAttentionPath('oq-8');
  const { ask, asks, ...old } = s.state();
  assert.ok(ask && asks);
  fs.writeFileSync(file, JSON.stringify(old));
  assert.match(s.prompt(TASK, 'task-notification'), /Shall I push\?/);
  assert.equal(s.state().openAsk, true);
});

test('a wake-up keeps showing the question that holds the session up, not a newer one that does not', () => {
  const s = session('oq-9');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  s.prompt(TASK, 'task-notification');
  s.reply('Keep the soft version? I recommend yes.\n\nStatus: waiting on the tests');
  assert.doesNotMatch(s.prompt(TASK, 'task-notification'), /soft version/);
  assert.equal(s.state().ask, 'Are you using the Pixel?');
});
