// The two hooks run for real, in a sandboxed home: a question outlives the
// wake-ups until he replies or the session says what became of it, and the
// session is told how to say so when it wakes up.
const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { getAttentionPath, readAttentionState, writeAttentionState } = require('../lib/attention-state');
const { createSettledCheck } = require('../lib/settled-while-working');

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
    reply(text, tasks = [{ description: 'tests' }]) {
      add({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
      run('hook.js', { hook_event_name: 'Stop', last_assistant_message: text, background_tasks: tasks, session_crons: [] });
      add({ type: 'system', subtype: 'stop_hook_summary' });
      return readAttentionState(id);
    },
    add,
    /** A text it writes while it works, before the next tool call. */
    says: (text) => add({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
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
  assert.doesNotMatch(told, /Can wait/i);
  // Terminal Resume keeps the mark while it works.
  assert.deepEqual([s.state().state, s.state().openAsk], ['working', true]);

  // A second wake-up says nothing new, and the question is still known.
  assert.equal(s.prompt(PEER, 'peer'), '');
  assert.deepEqual([s.state().openAsk, s.state().ask], [true, 'Are you using the Pixel at the moment?']);

  const kept = s.reply('TestsLane tries again.\n\nStatus: waiting on TestsLane');
  assert.deepEqual([kept.state, kept.openAsk], ['needs-you', true]);
  s.prompt(TASK, 'task-notification');
  const cleared = s.reply('It was our own script.\n\nSettled: are you using the Pixel?\nStatus: waiting on TestsLane');
  assert.deepEqual([cleared.state, cleared.openAsk, cleared.ask], ['waiting', undefined, undefined]);
  assert.equal(s.prompt(TASK, 'task-notification'), '', 'nothing left to say');
});

test('a question the session goes on without is marked, and the reminder names it', () => {
  const s = session('oq-2');
  s.prompt('build it');
  const w = s.reply('Keep the soft version? I recommend yes.\n\nStatus: waiting on the tests');
  assert.deepEqual([w.state, w.openAsk, w.ask], ['needs-you', true, 'Keep the soft version? I recommend yes.']);
  assert.match(s.prompt(TASK, 'task-notification'), /Keep the soft version\?/);
  assert.deepEqual([s.state().state, s.state().openAsk], ['working', true], 'kept while it works');
  s.prompt('yes, keep it');
  assert.deepEqual([s.state().openAsk, s.state().ask], [undefined, undefined]);
  assert.equal(s.reply('Kept.\n\nStatus: waiting on the tests').state, 'waiting');
  assert.equal(s.prompt(TASK, 'task-notification'), '', 'nothing open, nothing to say');
});

test('a question 3.12 kept without a mark gets it at the next wake-up', () => {
  const s = session('oq-10');
  s.prompt('build it');
  writeAttentionState('oq-10', { state: 'waiting', reason: 'said', detail: 'CI', declares: true, ask: 'Keep it?', asks: [{ text: 'Keep it?', holds: false }] });
  assert.match(s.prompt(TASK, 'task-notification'), /Keep it\?/);
  assert.equal(s.state().openAsk, true);
});

test('a woken session is told once per question', () => {
  // 2026-12-30: 276 of 479 reminders in two days repeated the one before.
  const s = session('oq-20');
  const wake = () => s.prompt(TASK, 'task-notification');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  assert.match(wake(), /Pixel/);
  assert.equal(s.reply('Two tests left.\n\nStatus: waiting on the tests').state, 'needs-you');
  assert.equal(wake(), '', 'the same question');
  assert.equal(s.state().openAsk, true, 'the mark stays');
  // A new question brings all of them back: "Settled:" would close both.
  s.reply('May I delete the 24 folders?\n\nStatus: needs you');
  const both = wake();
  assert.match(both, /Pixel/);
  assert.match(both, /24 folders/);
  assert.equal(wake(), '');
  // He writes, and the session asks the same again: that is a new question.
  s.prompt('not yet');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  assert.match(wake(), /Pixel/);
});

test('a question that was settled and asked again is told again', () => {
  const s = session('oq-21');
  const wake = () => s.prompt(TASK, 'task-notification');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  assert.match(wake(), /Pixel/);
  s.reply('Our own script.\n\nSettled: the Pixel\nStatus: waiting on the tests');
  assert.equal(wake(), '');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  assert.match(wake(), /Pixel/);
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
  assert.match(told, /keep the line for the end of your turn/, 'or the open one would lose its mark early');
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

test('"Can wait" keeps the mark when the wake-up beats the Stop hook', () => {
  const s = session('oq-7');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  s.prompt(TASK, 'task-notification');
  s.add({ type: 'assistant', message: { content: [{ type: 'text', text: 'On it.\n\nCan wait: the Pixel\nStatus: waiting on TestsLane' }] } });
  assert.equal(s.prompt(TASK, 'task-notification'), '', 'told already');
  assert.deepEqual([s.state().openAsk, s.state().ask], [true, 'Are you using the Pixel?']);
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

test('a wake-up names both questions and shows the newest', () => {
  const s = session('oq-9');
  s.prompt('build it');
  s.reply('Are you using the Pixel?\n\nStatus: needs you');
  s.prompt(TASK, 'task-notification');
  s.reply('Keep the soft version? I recommend yes.\n\nStatus: waiting on the tests');
  assert.match(s.prompt(TASK, 'task-notification'), /Pixel.*soft version/);
  assert.equal(s.state().ask, 'Keep the soft version? I recommend yes.');
});

// ---- settled while the session works (2026-12-27) ----

const log = () => fs.readFileSync(path.join(path.dirname(getAttentionPath('x')), 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));

test('the mark goes while the session works, as soon as it says so', () => {
  const s = session('ow-1');
  const check = createSettledCheck();
  s.prompt('draw the stickers');
  s.reply('Does a sticker lie right?\n\nStatus: needs you');
  assert.deepEqual(check(), []);
  assert.match(s.prompt(PEER, 'peer'), /as soon as you know/);
  assert.deepEqual(check(), [], 'nothing said yet');
  s.says('Reading the mail first.');
  assert.deepEqual(check(), []);
  assert.equal(s.state().openAsk, true);

  const { updatedAt } = s.state();
  s.says('Settled: does a sticker lie right? He told LookMac.\n\nNow the two cards.');
  assert.deepEqual(check(), ['ow-1']);
  const now = s.state();
  assert.deepEqual([now.state, now.openAsk, now.ask, now.asks], ['working', undefined, undefined, undefined]);
  assert.equal(now.updatedAt, updatedAt, 'no newer than the wake-up, so it cannot beat a hook');
  assert.deepEqual(check(), [], 'once');
  const last = log().pop();
  assert.deepEqual([last.sessionId, last.event, last.to, last.detail], ['ow-1', 'settled', 'working/settled', 'Does a sticker lie right?']);

  // A second wake-up in the same turn has nothing to say, and the turn ends without the mark.
  assert.equal(s.prompt(TASK, 'task-notification'), '');
  assert.equal(s.reply('Both cards are in.\n\nStatus: waiting on the review').state, 'waiting');
});

test('"Can wait" leaves the mark on while the session works', () => {
  const s = session('ow-2');
  const check = createSettledCheck();
  s.prompt('draw the stickers');
  s.reply('Does a sticker lie right?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  s.says('Can wait: the sticker question');
  s.says('Settled: the colour\nCan wait: the sticker question');
  assert.deepEqual(check(), []);
  assert.equal(s.state().openAsk, true);
});

test('a second wake-up in the same turn counts what was said since the first', () => {
  const s = session('ow-3'); // no window open: only the hooks run
  s.prompt('draw the stickers');
  s.reply('Does a sticker lie right?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  s.says('Settled: the sticker question');
  s.says('The first card is drawn.');
  assert.equal(s.prompt(TASK, 'task-notification'), '');
  assert.equal(s.state().openAsk, undefined);
});

test('what was said before the wake-up, by a subagent or in a code block settles nothing', () => {
  const s = session('ow-4');
  const check = createSettledCheck();
  s.prompt('draw the stickers');
  s.says('Settled: the colour');
  s.reply('Does a sticker lie right?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  s.add({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'Settled: the stickers' }] } });
  s.add({ type: 'user', message: { content: [{ type: 'tool_result', content: 'Settled: the stickers' }] } });
  s.says('```\nSettled: the stickers\n```');
  assert.deepEqual(check(), []);
  assert.equal(s.state().openAsk, true);
});

test('a line written in two pieces, or after a large tool result, is found', () => {
  const s = session('ow-5');
  const check = createSettledCheck();
  s.prompt('draw the stickers');
  s.reply('Does a sticker lie right?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  assert.deepEqual(check(), []);
  const line = JSON.stringify({ timestamp: new Date().toISOString(), type: 'assistant', message: { content: [{ type: 'text', text: 'Settled: ναι, οι στικερ' }] } }) + '\n';
  const bytes = Buffer.from(line);
  const cut = bytes.indexOf(Buffer.from('ν')) + 1; // inside a two-byte letter
  const file = s.state().transcriptPath;
  s.add({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(3 * 1024 * 1024) }] } });
  fs.appendFileSync(file, bytes.subarray(0, cut));
  assert.deepEqual(check(), []);
  fs.appendFileSync(file, bytes.subarray(cut));
  assert.deepEqual(check(), ['ow-5']);
});

test('a new question survives a wake-up that beats its Stop hook', () => {
  // The Stop hook runs async. When the wake-up's hook starts later and writes first, the Stop's write is dropped.
  const ends = (s, text) => { s.says(text); s.add({ type: 'system', subtype: 'stop_hook_summary' }); };
  const NEW = 'May I delete the 24 folders?\n\nStatus: needs you';
  const begin = (id) => {
    const s = session(id);
    s.prompt('draw the stickers');
    s.reply('Which colour?\n\nStatus: needs you');
    s.prompt(PEER, 'peer');
    return s;
  };
  const kept = (s) => {
    assert.match(s.prompt(TASK, 'task-notification'), /24 folders/);
    assert.deepEqual([s.state().openAsk, s.state().ask], [true, 'May I delete the 24 folders?']);
  };
  const a = begin('ow-9');
  a.says('Settled: which colour');
  ends(a, NEW);
  kept(a);

  const b = begin('ow-10');
  b.says('Settled: which colour');
  assert.deepEqual(createSettledCheck()().filter(id => id === 'ow-10'), ['ow-10'], 'the extension saw it first');
  ends(b, NEW);
  kept(b);

  const c = begin('ow-11'); // no status line under it
  ends(c, 'Settled: which colour\n\nMay I delete the 24 folders?');
  kept(c);

  const d = session('ow-12'); // nothing open before
  d.prompt('tidy up');
  d.reply('On it.\n\nStatus: waiting on the tests');
  d.prompt(TASK, 'task-notification');
  ends(d, NEW);
  kept(d);

  // The first question, still open, is not forgotten either.
  const e = begin('ow-13');
  ends(e, NEW);
  assert.match(e.prompt(TASK, 'task-notification'), /Which colour.*24 folders/);
});

test('the check leaves a finished reply to its Stop hook, so the two do not write at once', () => {
  const s = session('ow-14');
  s.prompt('draw the stickers');
  s.reply('Which colour?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  s.says('Blue it is.\n\nSettled: which colour\nStatus: waiting on the review');
  assert.deepEqual(createSettledCheck()().filter(id => id === 'ow-14'), []);
});

test('the mark also goes when a permission prompt came in between', () => {
  const s = session('ow-15');
  const check = createSettledCheck();
  s.prompt('draw the stickers');
  s.reply('Which colour?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  writeAttentionState('ow-15', { state: 'needs-you', reason: 'permission', detail: 'Bash' });
  s.says('Settled: which colour');
  assert.deepEqual(check().filter(id => id === 'ow-15'), ['ow-15']);
  // A prompt that is still up keeps its own mark.
  assert.deepEqual([s.state().state, s.state().reason, s.state().detail, s.state().openAsk], ['needs-you', 'permission', 'Bash', undefined]);
});

test('a second wake-up finds the line behind a lot of tool output', () => {
  const s = session('ow-16');
  s.prompt('draw the stickers');
  s.reply('Which colour?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  s.says('Settled: which colour');
  for (let i = 0; i < 6; i++) s.add({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(200 * 1024) }] } });
  assert.equal(s.prompt(TASK, 'task-notification'), '');
  assert.equal(s.state().openAsk, undefined);
});

test('a hook that writes first wins over the check', () => {
  const s = session('ow-6');
  s.prompt('draw the stickers');
  s.reply('Does a sticker lie right?\n\nStatus: needs you');
  s.prompt(PEER, 'peer');
  s.says('Settled: the stickers');
  const check = createSettledCheck({ write: (id, fields, opts) => {
    // The Stop hook lands between the check's read and its write.
    writeAttentionState(id, { state: 'needs-you', reason: 'stop', openAsk: true, ask: 'And now?' });
    return writeAttentionState(id, fields, opts);
  } });
  assert.deepEqual(check(), []);
  assert.deepEqual([s.state().state, s.state().ask], ['needs-you', 'And now?']);
});

test('the check copes with a missing folder, a missing transcript and sessions without status lines', () => {
  const dir = path.dirname(getAttentionPath('x'));
  const away = `${dir}-away`;
  const check = createSettledCheck();
  fs.renameSync(dir, away);
  try { assert.deepEqual(check(), []); } finally { fs.renameSync(away, dir); }
  writeAttentionState('ow-7', { state: 'working', reason: 'prompt', openAsk: true, ask: 'A?', declares: true, transcriptPath: path.join(sandboxHome, 'gone.jsonl') });
  const s = session('ow-8');
  s.prompt('build it');
  s.reply('Shall I push?');
  s.prompt(TASK, 'task-notification');
  s.says('Settled: the push');
  assert.deepEqual(check(), []);
  assert.equal(readAttentionState('ow-7').openAsk, true);
});

test('a wait for his answer in another tab gets no two-hour limit, other waits keep it', () => {
  // d9d51de6, 0ca69567 (twice) and f0edbf17, 26 to 28 December: "nothing can wake it", and the
  // tab that asked him was open, with a mark of its own.
  const limit = (id, on) => {
    const s = session(id);
    s.prompt('go');
    const { state, reason, staleAt } = s.reply(`It's ready.\n\nStatus: waiting on ${on}`, []);
    assert.equal(`${state}/${reason}`, 'waiting/said');
    return !!staleAt;
  };
  assert.equal(limit('ol-1', 'your pick in the "Acme build coordinator" tab'), false);
  assert.equal(limit('ol-2', "your answers to questions 20, 23, 24 and 27 in LookMac's tab"), false);
  assert.equal(limit('ol-3', "your answer about the livery design, in LookMac's tab"), false);
  assert.equal(limit('ol-4', "the front lamp's first pictures from the new session, the measurements behind them, and the lead's second look; your pick goes in LookMac's tab"), false);
  assert.equal(limit('ol-5', "Lily's review"), true);
  assert.equal(limit('ol-6', 'the review in the "Closed" tab'), true);
});
