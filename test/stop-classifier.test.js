const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyStop, pendingMail, entryOrigin } = require('../lib/stop-classifier');
const { parseStatus, leftForHim } = require('../lib/declared-status');

const human = (text = 'do the thing') => ({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
const peerWake = () => ({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'agent-chat' }, message: { role: 'user', content: 'AGENT CHAT INBOX NOTIFICATION. ...' } });
const taskWake = () => ({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'task-notification' }, prompt: '<task-notification>...' } });
const post = (input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__agent-chat__post', input }] } });
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const stopped = () => ({ type: 'system', subtype: 'stop_hook_summary' });
const stop = (msg, extra = {}) => ({ hook_event_name: 'Stop', last_assistant_message: msg, background_tasks: [], session_crons: [], ...extra });
const mark = (msg, entries = [], extra, opts) => { const r = classifyStop(stop(msg, extra), entries, opts); return `${r.state}/${r.reason}`; };
const task = { background_tasks: [{ description: 'Watch CI' }] };

// ---- the line itself ----

test('parseStatus: the three lines, plain or in markdown', () => {
  assert.deepEqual(parseStatus('Pushed.\n\nStatus: needs you'), { status: 'needs-you', what: '', body: 'Pushed.' });
  assert.deepEqual(parseStatus('Pushed.\n\nStatus: waiting on CI for #17'), { status: 'waiting', what: 'CI for #17', body: 'Pushed.' });
  assert.deepEqual(parseStatus('Status: done'), { status: 'done', what: '', body: '' });
  for (const l of ['**Status: done**', '`Status: done`', '**Status:** done', 'status: Done.', 'Status: done\n\n']) assert.equal(parseStatus(`x\n${l}`).status, 'done', l);
  assert.equal(parseStatus('x\n**Status: waiting on Lily\u2019s review**').what, 'Lily\u2019s review');
});

test('parseStatus: a trailing Tip block does not hide the line', () => {
  assert.equal(parseStatus('Done.\n\nStatus: done\n\n---\n**Tip:** say the goal first.').status, 'done');
});

test('parseStatus: the line still counts below the Tip block', () => {
  // 2 of the first 264 real replies, 8829b979 and ac2c001f.
  assert.deepEqual(parseStatus('CI runs.\n\n---\n**Tip:** say the goal first?\n\nStatus: waiting on CI'), { status: 'waiting', what: 'CI', body: 'CI runs.' });
});

test('parseStatus: anything else is no status', () => {
  for (const m of ['', 'All done.', 'Status: done, I think', 'Status: waiting', 'Status: blocked', 'End with `Status: done` please', 'Status: done\nOne more thing.', undefined, 5]) {
    assert.equal(parseStatus(m).status, '', String(m));
  }
});

// ---- declared status ----

test('needs you: marked, sticky, and its question is the detail', () => {
  assert.deepEqual(classifyStop(stop('Built.\n\nShould I push?\n\nStatus: needs you'), []),
    { state: 'needs-you', reason: 'stop', detail: 'Should I push?', declares: true, openAsk: true });
  assert.equal(classifyStop(stop('Here is the page.\nMore.\n\nStatus: needs you'), []).detail, 'Here is the page.');
  assert.equal(mark('Your call.\n\nStatus: needs you', [], task), 'needs-you/stop', 'beats a running task');
});

test('waiting: the reason is what can wake it, the detail is what it said', () => {
  assert.equal(mark('Pushed.\n\nStatus: waiting on CI', [], task), 'waiting/background');
  assert.equal(classifyStop(stop('Pushed.\n\nStatus: waiting on CI', task), []).detail, 'CI');
  assert.equal(mark('Asked.\n\nStatus: waiting on tr', [human(), post({ to: 'tr' })]), 'waiting/peer');
  assert.equal(mark('Pushed.\n\nStatus: waiting on the merge of #73'), 'waiting/said');
});

test('done: beats old unanswered mail, not a running task', () => {
  assert.equal(mark('All merged.\n\nStatus: done'), 'done/declared');
  assert.equal(mark('Reported.\n\nStatus: done', [human(), post({ to: 'tr' })]), 'done/declared');
  assert.equal(mark('All merged.\n\nStatus: done', [], task), 'waiting/background');
});

test('the wording above the line no longer matters', () => {
  for (const m of ['I have your go, so I\u2019m pushing now.', 'Nothing is needed from you right now.', 'Closing now.', 'PCDesk will then ask for your go.', 'Merged on your go.', 'Why did it fail? The cache.']) {
    assert.equal(mark(`${m}\n\nStatus: waiting on CI`), 'waiting/said', m);
    assert.equal(mark(`${m}\n\nStatus: done`), 'done/declared', m);
  }
});

// ---- nothing gets lost ----

test('no line from a session that writes them is needs-you, even with a running task', () => {
  assert.equal(mark('Pushed, CI is running.', [], task, { declares: true }), 'needs-you/undeclared');
  assert.equal(mark('Status: probably fine', [], task, { declares: true }), 'needs-you/undeclared');
});

test('a session that never wrote a line keeps the waits that need no wording', () => {
  assert.equal(mark('Started.', [], task), 'waiting/background');
  assert.equal(mark('Later.', [], { session_crons: [{ prompt: 'check CI' }] }), 'waiting/background');
  assert.equal(mark('Posted.', [human(), post({ to: 'tr' })]), 'waiting/peer');
  assert.equal(mark('Posted.', [human(), post({ to: 'tr', fyi: true })]), 'needs-you/undeclared');
  assert.equal(mark('Here is the result.'), 'needs-you/undeclared');
  assert.equal(mark('Should I push?', [], task), 'needs-you/undeclared');
});

test('a quiet status under a question is raised', () => {
  for (const m of ['Built.\n\nShould I push?', '\u2753 **Q1** - Which one?\n\u27a1\ufe0f A\n\nThe build runs.', 'Ship it? I recommend yes.\n\nThe build runs.']) {
    assert.equal(mark(`${m}\n\nStatus: waiting on the build`, [], task), 'needs-you/raised', m);
    assert.equal(mark(`${m}\n\nStatus: done`), 'needs-you/raised', m);
  }
});

test('a question answered with "I\'d say" or "I\'d let" is a question to him too', () => {
  // 2026-12-24 20:57: drawn as done, with two open questions (names changed).
  const real = [
    "2. That value is the library's default. Do you want someone to look that up? I'd say yes, before anyone builds a fix.",
    '1. Can `TabOne` or `TabTwo` commit them? I\u2019d let `TabOne` do it. Tell them in their tab.',
  ];
  for (const m of real) assert.equal(mark(`${m}\n\nReply ok and I'll close this session.\n\nStatus: done`), 'needs-you/raised', m);
  assert.equal(mark("Why did it fail? I'd forgotten the flag.\n\nIt passes now.\n\nStatus: done"), 'done/declared');
});

test('something that waits for him elsewhere does not overrule a quiet status', () => {
  // Real replies marked "needs you" by their wording, 2026-12-23 to 25 (shortened). None had
  // anything to answer in its own tab.
  const real = [
    // "Nothing here needs you right now" stood below it, and seven later stops repeated the mark.
    '- **Disk:** 13 GB free. The scratch folder is the biggest one I found. It has a clean-up list waiting for you, since you asked it not to remove anything.\n\nNothing here needs you right now.', // 6c66107c, 12-25 09:00
    'The account is at 98%, so its extra reset is also waiting for you.', // 6c66107c, 12-24 17:17
    '**Still with you:**\n- **Achilleas:** send the reply about the sandbox. It\'s in the "Sandbox" tab.', // c94a83a7, 12-23 16:10
    'Two things still wait for you at the PC, when it suits you:\n- PCDesk is asking for your yes.', // 698d6543, 12-23 16:00
    "**Two other tabs last told me they're waiting for you:**\n- **`invoices`:** the plan is ready.", // 307261f7, 12-24 14:30
    '- Lines like "needs your OK" no longer count. A question to you, or a "still with you" line, still does.', // cbf1478c, 12-24 13:37
    "**The PC still needs two things from you:** the yes in the `harness-pc` tab, because it won't take my word for yours, and every Claude window there closed.", // ebb0a82a, 12-24 12:23
    "I haven't changed anything myself, since `StatusLineMark` owns that fix. The new wording needs your OK, and I asked it to get that from you in its own tab.", // ebb0a82a, 12-24 12:38
  ];
  for (const m of real) {
    assert.equal(mark(`${m}\n\nStatus: waiting on the PC`, [], task), 'waiting/background', m);
    assert.equal(mark(`${m}\n\nStatus: done`), 'done/declared', m);
    // The same from an earlier stop, after a wake-up.
    assert.equal(mark('CI is green.\n\nStatus: done', [human(), said(`${m}\n\nStatus: waiting on the PC`), stopped(), taskWake()]), 'done/declared', m);
  }
});

test('the detail shows the question, also when it stands far into its line', () => {
  // 677344bf, 2026-12-24 02:07. The mod open-question finds the reply by this text, so it stays a piece of it.
  const line = "One thing to know: I raised the script time limit to 15 seconds on the first account and the second only. I haven't checked the third one's settings, so the warning may come back. **Do you want me to make the same change there?** I recommend yes.";
  for (const status of ['needs you', 'waiting on the build']) {
    const { detail } = classifyStop(stop(`${line}\n\nThe build runs.\n\nStatus: ${status}`, task), []);
    assert.equal(detail, '**Do you want me to make the same change there?** I recommend yes.');
    assert.ok(line.includes(detail));
  }
  // A question he can already see keeps its line whole, also with a second one further in.
  const two = '1. **How do the hits feel?** A cone you hit head on often falls within a metre or so, and then the car drives over it without slowing. Is that right, or should it fly further?';
  assert.ok(classifyStop(stop(`${two}\n\nStatus: needs you`), []).detail.startsWith('1. **How do the hits feel?**'));
});

test('the detail is a question, not a "?" inside a web address', () => {
  const url = 'H: http://localhost:3035/tar/?map=tsabuka&layout=short&ghostlook=h';
  const { detail } = classifyStop(stop(`Which one should the ghost have, G or H?\n\nG: http://localhost:3035/tar/?map=tsabuka\n${url}\n\nReload the page first.\n\nStatus: needs you`), []);
  assert.equal(detail, 'Which one should the ghost have, G or H?');
  // The address comes first in a long line: still cut to the sentence that asks.
  const line = `Open http://localhost:3035/tar/?map=tsabuka&layout=short and drive one lap with the ghost on, then one lap with the ghost off. Does it stay beside you?`;
  assert.equal(classifyStop(stop(`${line}\n\nStatus: needs you`), []).detail, 'Does it stay beside you?');
  // Marks around the question mark don't hide it.
  for (const ask of ['**Ship it?** Both are ready.', 'Is it "done?" or not', 'Ship it (today?), or wait']) {
    assert.equal(classifyStop(stop(`${ask}\n\nThe page is http://localhost/?a=1\n\nStatus: needs you`), []).detail, ask);
  }
});

test('the detail is the question, not an errand line above it', () => {
  for (const ask of ['1. Ship it? I recommend yes.', '2. **Add the sentence to the README?** It says where the mark comes from.']) {
    const { detail } = classifyStop(stop(`My reply quoted the words "still with you".\n\n${ask}\n\nIt takes a minute.\n\nStatus: needs you`), []);
    assert.equal(detail, ask);
  }
  assert.equal(classifyStop(stop('Both are built.\n\nThe key is still with you.\n\nStatus: needs you'), []).detail, 'The key is still with you.');
});

test('without a status line the wider wording still counts', () => {
  assert.equal(mark('It needs your go.', [], task), 'needs-you/undeclared');
  assert.equal(mark('Two things from you: the key and the date.', [], task), 'needs-you/undeclared');
});

test('leftForHim: plain reports and code are not errands', () => {
  for (const m of ['Is it the cache? Yes, fixed.\n\nPushed.', 'I\u2019ll tell you when CI is green.', 'It\u2019s waiting for Lily.', '```\nneeds your go\n```\nPushed.', 'You don\u2019t need to do anything.']) {
    assert.equal(leftForHim(m), '', m);
  }
});

test('an unanswered "needs you" outlasts wake-ups that end quietly', () => {
  const turn = [human(), said('Should I rename it?\n\nStatus: needs you'), stopped(), taskWake(), said('CI is green.\n\nStatus: waiting on Lily')];
  const r = classifyStop(stop('CI is green.\n\nStatus: waiting on Lily', task), turn);
  assert.deepEqual([r.state, r.reason, r.detail, r.openAsk], ['needs-you', 'stop', 'Should I rename it?', true]);
  assert.equal(mark('Peer agreed.\n\nStatus: done', [human(), said('Pick one.\n\nStatus: needs you'), stopped(), peerWake(), said('Peer agreed.\n\nStatus: done'), stopped()]), 'needs-you/stop');
});

test('an earlier stop without a line stays open if it was marked open then', () => {
  const turn = [human(), said('Pick A or B.'), stopped(), taskWake()];
  assert.equal(mark('CI is green.\n\nStatus: waiting on Lily', turn, {}, { declares: true, openAsk: true }), 'needs-you/stop');
});

test('replies from before a session learned the rule are not open questions', () => {
  // 35d0a2da on the PC, 2026-12-24: two replies without a line, then "waiting on".
  const turn = [human(), said('The lap test runs. I don\u2019t need anything from you yet.'), stopped(), taskWake(), said('Half way. I don\u2019t need anything from you yet.'), stopped(), taskWake()];
  const now = 'Slides next.\n\nStatus: waiting on the whole-lap test';
  assert.equal(mark(now, turn), 'waiting/said', 'its first status line');
  assert.equal(mark(now, turn, {}, { declares: true }), 'waiting/said', 'a later one');
  const asked = [human(), said('Should I rename it?'), stopped(), taskWake()];
  assert.equal(mark(now, asked), 'needs-you/stop', 'a real question still counts');
});

test('his reply clears it: a prompt, or an answered AskUserQuestion', () => {
  const asked = [human(), said('Rename it?\n\nStatus: needs you'), stopped()];
  assert.equal(mark('Renamed.\n\nStatus: waiting on CI', [...asked, human('yes')], task), 'waiting/background');
  const question = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] } };
  const answer = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'yes' }] } };
  assert.equal(mark('Renamed.\n\nStatus: waiting on CI', [...asked, taskWake(), question, answer], task), 'waiting/background');
});

test('an earlier quiet stop does not keep the mark up', () => {
  assert.equal(mark('Merged.\n\nStatus: done', [human(), said('Pushed.\n\nStatus: waiting on CI'), stopped(), taskWake()]), 'done/declared');
});

test('narration in the middle of a turn is not an earlier stop', () => {
  assert.equal(mark('Merged.\n\nStatus: done', [human(), said('Should this be cached? Checking.'), taskWake(), stopped()].slice(0, 2)), 'done/declared');
});

test('missing or malformed fields end in needs-you instead of throwing', () => {
  assert.equal(classifyStop({}, undefined).state, 'needs-you');
  assert.equal(classifyStop(null, null).state, 'needs-you');
  assert.equal(classifyStop({ background_tasks: 'nope', session_crons: null, last_assistant_message: 5 }, [null, 7]).state, 'needs-you');
});

test('detail is capped', () => {
  assert.ok(classifyStop(stop(`${'x'.repeat(500)}\n\nStatus: needs you`), []).detail.length <= 120);
});

// ---- who started a turn, and unanswered mail ----

const result = (id, content, extra = {}) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } });
const postAs = (id, to) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__agent-chat__post', input: { to } }] } });
const inbox = (id) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__agent-chat__inbox', input: {} }] } });

test('mail older than his last prompt still counts when the previous stop saved it', () => {
  const turn = [human('b')];
  const mail = pendingMail(turn, [{ id: 't0', to: 'tr' }]);
  assert.equal(mark('Noted.\n\nStatus: waiting on tr', turn, {}, { mail }), 'waiting/peer');
});

test('entryOrigin reads origin.kind on user entries and queued commands, ignores tool results', () => {
  assert.equal(entryOrigin(human()), 'human');
  assert.equal(entryOrigin(peerWake()), 'peer');
  assert.equal(entryOrigin(taskWake()), 'task-notification');
  assert.equal(entryOrigin({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }), null);
  assert.equal(entryOrigin({ type: 'assistant', message: { content: [] } }), null);
});

test('entryOrigin legacy fallback: plain non-meta text is human, tags and meta are not', () => {
  assert.equal(entryOrigin({ type: 'user', message: { content: 'please fix it' } }), 'human');
  assert.equal(entryOrigin({ type: 'user', message: { content: [{ type: 'text', text: 'please fix it' }] } }), 'human');
  assert.equal(entryOrigin({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }), null);
  assert.equal(entryOrigin({ type: 'user', isMeta: true, message: { content: 'Base directory for this skill' } }), null);
  assert.equal(entryOrigin({ type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation' } }), null);
});

test('pendingMail: only the addressee\'s reply, or a reply to that message, ends the wait', () => {
  const sent = [human(), postAs('p1', 'PCDesk'), result('p1', '{"message_id":"m1"}')];
  const read = (mail) => pendingMail([...sent, peerWake(), inbox('i1'), result('i1', JSON.stringify(mail))]).length;
  assert.equal(pendingMail(sent).length, 1);
  assert.equal(read([{ from: 'other', message_id: 'x' }]), 1);
  assert.equal(read([{ from: 'PCDesk', message_id: 'x' }]), 0);
  assert.equal(read([{ from: 'PCDesk-2', reply_to: 'm1' }]), 0);
});

test('pendingMail: a failed send is not waiting, an unreadable wake-up clears, replay is idempotent', () => {
  assert.equal(pendingMail([human(), postAs('p1', 'x'), result('p1', 'Nothing was sent.', { is_error: true })]).length, 0);
  assert.equal(pendingMail([human(), postAs('p1', 'x'), peerWake()]).length, 0);
  const turn = [human(), postAs('p1', 'x'), result('p1', '{"message_id":"m"}')];
  assert.deepEqual(pendingMail(turn, pendingMail(turn)).map(m => m.id), ['p1']);
});
