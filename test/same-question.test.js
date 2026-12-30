// Two tabs ask the user the same thing. The answer given in one is passed on by that
// session, to the one other tab, and only when the questions really match.
const { sandboxHome } = require('./helpers');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { questionsIn, match, sharedNote } = require('../lib/same-question');
const { getAttentionDir, readAttentionState } = require('../lib/attention-state');
const { getLogPath } = require('../lib/attention-log');

const same = (a, b) => match([a], [b]) !== null;

const project = path.join(sandboxHome, 'project');
const config = path.join(sandboxHome, '.claude');
const markers = path.join(config, 'sessions');
fs.mkdirSync(path.join(project, '.vscode'), { recursive: true });
fs.mkdirSync(markers, { recursive: true });
fs.writeFileSync(path.join(config, 'claude-notifications-config.json'), JSON.stringify({ muted: true }));
afterEach(() => { for (const f of fs.readdirSync(markers)) fs.rmSync(path.join(markers, f)); });

const env = { ...process.env, CLAUDE_PROJECT_DIR: project, CLAUDE_CONFIG_DIR: config };
delete env.OCTOSHELL_AGENT;
delete env.CLAUDE_NOTIFICATIONS_SKIP;

/** One open tab. pid: whose process it is; this test's own counts as running. */
function tab(id, title, pid = process.pid) {
  fs.writeFileSync(path.join(markers, `${id}.json`), JSON.stringify({ pid, sessionId: id, name: title }));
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
    hears(text, kind = 'human') {
      const out = run('hook-user-prompt.js', { hook_event_name: 'UserPromptSubmit', prompt: text });
      add({ type: 'user', origin: { kind }, message: { role: 'user', content: text } });
      return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
    },
    replies(text) {
      add({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
      run('hook.js', { hook_event_name: 'Stop', last_assistant_message: text, background_tasks: [], session_crons: [] });
      add({ type: 'system', subtype: 'stop_hook_summary' });
    },
    state: () => readAttentionState(id)
  };
}

const CONES_A = `Two things for you:

1. **The night light:** is it bright enough now? I'd say yes.
2. **The three cones at the back straight on the short track:** A turns them 15° past square to the road, B 30°. Which one? I'd take A.

Status: needs you: answers 1 and 2`;
const CONES_B = `**One question for you:** on the short track, where the road joins the back straight, how should the row of three cones stand?
- **A:** nearly straight across, leaning about 15 degrees the other way.
- **B:** leaning further, about 30 degrees.

Status: needs you: how the cones stand`;

// ---- which questions match ----

test('the questions of a reply are read one by one, with their options', () => {
  const [light, cones, ...rest] = questionsIn(CONES_A);
  assert.match(light, /^The night light/);
  assert.match(cones, /^The three cones.*B 30°\. Which one\?/);
  assert.deepEqual(rest, []);
  assert.match(questionsIn(CONES_B)[0], /three cones stand\? - \*\*A:\*\* nearly/);
  assert.deepEqual(questionsIn('Done.\n\n```\nreally?\n```\nSee https://x.dev/?a=1'), []);
});

test('the same question in other words matches', () => {
  assert.ok(same(questionsIn(CONES_A)[1], questionsIn(CONES_B)[0]));
  assert.ok(same('Should the server compress the map files? I recommend yes, because it cuts the wait by more than half on slow connections.',
    'Compress the map files on our server? I\'d say yes, because the wait on slow connections drops by more than half.'));
});

test('two questions of the same kind about different things do not', () => {
  // These share nearly all their words, and none of them says what it is about.
  assert.ok(!same('Can I commit this, bring in the latest `dev`, push the branch, open the pull request and ask for a review? I recommend yes.',
    'Can I open the help page PR? I\'d commit it, push it, open the PR to `dev` and ask for a review. I recommend yes.'));
  assert.ok(!same('May I push the `new-login` branch to your private GitHub? Nothing gets deployed. I\'d say yes.',
    'May I push the `dark-mode` branch to your private GitHub? It exists only on this machine. I\'d say yes, as a backup.'));
  assert.ok(!same('Merge now, yes or no?', 'Merge now, yes or no?'));
  // One branch name is one word, however long it is.
  assert.ok(!same('After the merge, can I delete the branch `feat/photo-import-full-mode` and its worktree `app-photo-import`?',
    'Can I commit this, push `feat/photo-import-full-mode` and open a PR? The message would be "photo-import: full mode".'));
});

// ---- what the session is told ----

test('his answer in one tab names the one other tab that asks the same', () => {
  const lead = tab('sq-1', 'Track lead'), other = tab('sq-2', 'Start page');
  const third = tab('sq-3', 'Help pages');
  lead.hears('go'); other.hears('go'); third.hears('go');
  other.replies(CONES_B);
  third.replies('May I write the help page about late returns, in all five languages?\n\nStatus: needs you: the help page');
  lead.replies(CONES_A);
  const note = lead.hears('1 yes 2 B');
  assert.match(note, /"Start page"/);
  assert.match(note, /three cones stand/);
  assert.match(note, /never a broadcast/);
  assert.doesNotMatch(note, /Help pages|late returns/);
  assert.ok(note.length < 900, `${note.length} characters`);
  // Told once: the question is answered here now.
  assert.equal(lead.hears('and one more thing'), '');
  // The hook itself changes nothing in the other tab.
  assert.equal(other.state().state, 'needs-you');
  assert.match(fs.readFileSync(getLogPath(), 'utf8'), /"event":"SameQuestion"/);
});

test('with several tabs on the same question it names one', () => {
  const lead = tab('sq-4', 'Track lead'), b = tab('sq-5', 'Start page'), c = tab('sq-6', 'Road signs');
  for (const t of [lead, b, c]) t.hears('go');
  b.replies(CONES_B); c.replies(CONES_B); lead.replies(CONES_A);
  const note = lead.hears('2 B');
  assert.equal([/Start page/, /Road signs/].filter(r => r.test(note)).length, 1);
});

test('nothing is said when it would only cost a turn', () => {
  const lead = tab('sq-7', 'Track lead'), other = tab('sq-8', 'Start page');
  lead.hears('go'); other.hears('go');
  other.replies(CONES_B);
  assert.equal(lead.hears('how is it going?'), '', 'nothing was asked here');
  lead.replies(CONES_A);
  assert.doesNotMatch(lead.hears('<task-notification>\n<task-id>x</task-id>\n</task-notification>', 'task-notification'), /Start page/, 'a wake-up is no answer');
  assert.equal(lead.hears('why is there a needs you here?'), '', 'a complaint about the mark is no answer');
  lead.replies(CONES_A);
  other.hears('B');
  assert.equal(lead.hears('2 B'), '', 'he answered there already');
});

test('a closed tab, a settled question and a switched off check stay silent', () => {
  const lead = tab('sq-9', 'Track lead'), gone = tab('sq-10', 'Start page', 2 ** 30);
  lead.hears('go'); gone.hears('go'); gone.replies(CONES_B); lead.replies(CONES_A);
  assert.equal(lead.hears('2 B'), '');
  const other = tab('sq-11', 'Road signs');
  other.hears('go'); other.replies(CONES_B); lead.replies(CONES_A);
  const off = path.join(getAttentionDir(), 'same-question-off');
  fs.writeFileSync(off, '');
  assert.equal(lead.hears('2 B'), '');
  fs.rmSync(off);
  other.replies('Settled: how the cones stand\n\nStatus: done'); lead.replies(CONES_A);
  assert.equal(lead.hears('2 B'), '');
});

test('sessions without status lines neither save nor compare questions', () => {
  const a = tab('sq-12', 'One'), b = tab('sq-13', 'Two');
  const ask = CONES_B.replace(/\n\nStatus:.*/, '');
  a.hears('go'); b.hears('go'); a.replies(ask); b.replies(ask);
  assert.doesNotMatch(JSON.stringify(a.state()), /parts/);
  assert.equal(a.hears('B'), '');
});

test('the note says how to reach the tab: by chat name, else by its title', () => {
  const found = { title: 'Start page', question: 'How do the cones stand?' };
  assert.match(sharedNote(found, { name: 'startpage', project: 'track' }), /agent-chat.*`startpage`.*project `track`/);
  assert.match(sharedNote(found, null), /SendMessage.*"Start page"/);
  assert.match(sharedNote({ ...found, question: 'One question:** how do the **cones** stand?' }, null), /"One question: how do the cones stand\?"/);
});
