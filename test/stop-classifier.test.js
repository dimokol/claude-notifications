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
  assert.deepEqual(parseStatus('Pushed.\n\nStatus: needs you'), { status: 'needs-you', what: '', settled: '', canWait: '', body: 'Pushed.' });
  assert.deepEqual(parseStatus('Pushed.\n\nStatus: waiting on CI for #17'), { status: 'waiting', what: 'CI for #17', settled: '', canWait: '', body: 'Pushed.' });
  assert.deepEqual(parseStatus('Status: done'), { status: 'done', what: '', settled: '', canWait: '', body: '' });
  for (const l of ['**Status: done**', '`Status: done`', '**Status:** done', 'status: Done.', 'Status: done\n\n']) assert.equal(parseStatus(`x\n${l}`).status, 'done', l);
  assert.equal(parseStatus('x\n**Status: waiting on Lily\u2019s review**').what, 'Lily\u2019s review');
});

test('parseStatus: a remark in brackets behind the status is fine', () => {
  // 18 of the 19 lines the hook couldn't read, 25 to 28 December. They were marked by luck: no status is a doubt.
  for (const l of ['Status: needs you (plug in the Mac)', "Status: needs you (the morning page, when you're up)", '**Status: needs you** (front A or front B)', 'Status: needs you (A (the red one) or B).']) assert.equal(parseStatus(`Built.\n\n${l}`).status, 'needs-you', l);
  for (const l of ['Status: done (all three merged)', '**Status: done (all three merged).**']) assert.equal(mark(`Merged.\n\n${l}`), 'done/declared', l);
  assert.equal(parseStatus('x\nStatus: waiting on CI (about 5 minutes)').what, 'CI (about 5 minutes)');
  for (const l of ['Status: done (mostly), check it', 'Status: done (']) assert.equal(parseStatus(`x\n${l}`).status, '', l);
});

test('parseStatus: "needs you" can say what for', () => {
  const what = (l) => { const { status, what } = parseStatus(`Built.\n\n${l}`); return `${status}|${what}`; };
  assert.equal(what('Status: needs you: plug in the Mac'), 'needs-you|plug in the Mac');
  for (const l of ['**Status: needs you: plug in the Mac.**', '**Status: needs you**: plug in the Mac', '**Status: needs you:** plug in the Mac', 'status: Needs you:plug in the Mac']) assert.equal(what(l), 'needs-you|plug in the Mac', l);
  assert.equal(what('Status: needs you: may I merge #31?'), 'needs-you|may I merge #31?');
  assert.equal(what('Status: needs you: your pick (front A or front B)'), 'needs-you|your pick (front A or front B)');
  for (const l of ['Status: needs you', 'Status: needs you:', 'Status: needs you: **']) assert.equal(what(l), 'needs-you|', l);
  for (const l of ['Status: needs your go', 'Status: done: all merged']) assert.equal(what(l), '|', l);
});

test('parseStatus: a trailing Tip block does not hide the line', () => {
  assert.equal(parseStatus('Done.\n\nStatus: done\n\n---\n**Tip:** say the goal first.').status, 'done');
});

test('parseStatus: the line still counts below the Tip block', () => {
  // 2 of the first 264 real replies, 8829b979 and ac2c001f.
  assert.deepEqual(parseStatus('CI runs.\n\n---\n**Tip:** say the goal first?\n\nStatus: waiting on CI'), { status: 'waiting', what: 'CI', settled: '', canWait: '', body: 'CI runs.' });
});

test('parseStatus: anything else is no status', () => {
  for (const m of ['', 'All done.', 'Status: done, I think', 'Status: waiting', 'Status: blocked', 'End with `Status: done` please', 'Status: done\nOne more thing.', undefined, 5]) {
    assert.equal(parseStatus(m).status, '', String(m));
  }
});

// ---- declared status ----

test('needs you: marked, sticky, and its question is the detail', () => {
  assert.deepEqual(classifyStop(stop('Built.\n\nShould I push?\n\nStatus: needs you'), []),
    { state: 'needs-you', reason: 'stop', detail: 'Should I push?', declares: true, openAsk: true, ask: 'Should I push?', asks: [{ text: 'Should I push?', holds: true, parts: ['Should I push?'] }] });
  assert.equal(classifyStop(stop('Here is the page.\nMore.\n\nStatus: needs you'), []).detail, 'Here is the page.');
  assert.equal(mark('Your call.\n\nStatus: needs you', [], task), 'needs-you/stop', 'beats a running task');
});

test('needs you, with what for: that is what it shows, not the first line or the first question', () => {
  // 2026-12-28: 106 of 448 "needs you" replies had no question, so they showed their first line.
  const r = classifyStop(stop('The export works.\nAll 40 files are there.\n\nPlug in the Mac and say so here.\n\nStatus: needs you: plug in the Mac'), []);
  assert.deepEqual(r, { state: 'needs-you', reason: 'stop', detail: 'plug in the Mac', declares: true, openAsk: true, ask: 'plug in the Mac', asks: [{ text: 'plug in the Mac', holds: true }] });
  assert.equal(classifyStop(stop('1. Merge it? I recommend yes.\n2. Is the wording OK?\n\nStatus: needs you: your go to merge, and the wording'), []).ask, 'your go to merge, and the wording');
  assert.equal(classifyStop(stop(`Ok.\n\nStatus: needs you: ${'x'.repeat(200)}`), []).detail.length, 120);
});

test('needs you, with what for: stays open over wake-ups, once, until it is settled', () => {
  const turn = [human(), said('Built.\n\nStatus: needs you: plug in the Mac'), stopped(), taskWake()];
  const again = classifyStop(stop('CI is green.\n\nStatus: waiting on CI', task), turn);
  assert.equal(`${again.state}/${again.ask}`, 'needs-you/plug in the Mac');
  assert.equal(classifyStop(stop('CI is green.\n\nStatus: needs you: plug in the Mac'), turn).asks.length, 1);
  assert.equal(mark('Settled: plug in the Mac\nStatus: done', turn), 'done/declared');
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

test('a question it only announces is not a question yet', () => {
  // 7ad36503, 2026-12-31 17:16 and 22:42, and 7a022d14, 2026-12-25: asked later, or by another tab.
  for (const m of [
    "You'll see the sample before anything goes on the whole track. Then I'll ask you just one thing: is this the quality you want everywhere?",
    "Then I'll ask you one thing: is this the quality you want all round the track?",
    'This session is nearly full, so a fresh tab goes on. It will ask you the one open question again: should each wheel lean as computed, and is v1.2 fine? I recommend yes.'
  ]) {
    assert.equal(mark(`${m}\n\nStatus: waiting on the sample, nothing for you to do right now`), 'waiting/said', m);
    assert.equal(mark(`${m}\n\nStatus: done`), 'done/declared', m);
  }
  // Asked now, whatever it says about later.
  for (const m of [
    'Is this the quality you want everywhere?',
    "I'll ask you about the kerbs later. Is this the quality you want everywhere?",
    "Then I'll ask you one thing: is the colour right? And may I delete the old samples?",
    "**One question for you:** may I push the three commits? I'd say yes. I'll ask you about the rest when the suite has passed."
  ]) assert.equal(mark(`${m}\n\nStatus: waiting on the sample`), 'needs-you/raised', m);
});

test('"done" under a question is raised', () => {
  for (const m of ['Built.\n\nShould I push?', '\u2753 **Q1** - Which one?\n\u27a1\ufe0f A\n\nThe build runs.', 'Ship it? I recommend yes.\n\nThe build runs.']) {
    assert.equal(mark(`${m}\n\nStatus: done`), 'needs-you/raised', m);
  }
});

// ---- a question keeps the mark, also while the session goes on (2026-12-28) ----

// 6ca5d2a0, 2026-12-28 01:53, shortened: five questions, no mark. He: "when there are questions
// for me to answer or anything really, then we should have the 'Need you'".
const FIVE = `WheelLane's plan is ready. It has five questions, none urgent. Reply "all rec" to take every recommendation:

1. **How far should you turn the wheel for full lock?** The G29 turns 450° each way. *Rec: full lock at 450°.* Matching the car would leave 7% out of reach.
2. **Should the game remember that force feedback is on?** *Rec: yes.*

WheelLane is still building the parts that don't need the wheel.`;

test('"waiting on" under a question is marked, like "done"', () => {
  const real = [
    "Your call, no rush: is this the right amount of bend, or do you want more or less? I'd keep it as it is.", // 5b48941d 12-26 09:45
    '**For you, no rush.** Neither of these stops the work:\n1. Should the admin pages be built like these drawings?', // e65b4039 12-26 09:05
    'Does the soft version stay? I recommend yes. I\'m carrying on with it meanwhile, and it can be undone.', // f994de9c 12-26 02:41
    FIVE,
  ];
  for (const m of real) {
    const asked = `${m}\n\nStatus: waiting on CI`;
    const r = classifyStop(stop(asked, task), [human()]);
    assert.deepEqual([r.state, r.reason, r.openAsk, m.includes(r.ask.replace(/…$/, '')), r.detail], ['needs-you', 'raised', true, true, r.ask], m);
    // It stays until he answers, whatever wakes the session and however that turn ends.
    const later = [human(), said(asked), stopped(), taskWake()];
    for (const end of ['The tests pass.\n\nStatus: waiting on the review', 'All merged.\n\nStatus: done']) {
      const l = classifyStop(stop(end, task), later);
      assert.deepEqual([l.state, l.reason, l.ask], ['needs-you', 'stop', r.ask], m);
    }
    // Not after his reply, or once the session says it's settled.
    assert.equal(mark('On it.\n\nStatus: waiting on the review', [...later, human('keep it')], task), 'waiting/background', m);
    assert.equal(mark('On it.\n\nSettled: he told LookMac\nStatus: waiting on the review', later, task), 'waiting/background', m);
  }
});

test('a question he is asked in a numbered list, or after a label, counts wherever it stands', () => {
  const real = [ // all from replies that ended "waiting on", 2026-12-24 to 27
    ['1. May I delete about 4 GB of old files? It\'s one list with a section for each session.\n2. **Handovers:** may a session still hand over at red?', '1. May I'], // 09f27027
    ['**Question for you:** may I also train on the PC at night? It would add a second machine.', '**Question'], // 3cb1dc40
    ['**Still open:** may I also train on the PC at night? The training code would have to be copied there.', '**Still open'],
    ['**One question, no rush:** once you\'ve tried the page, should any default key change? I\'ve left them all as they were.', '**One question'], // f59ea80e
    ['**Your pick:** which wing does the Street build wear: A, B or stock? LookMac recommends A.', '**Your pick'], // 06068778
    ['One question is still open for you, here or in LookMac\'s tab: which lamp goes on the MX-5? Both are built.', 'One question'], // 4a1a6767
    ['I haven\'t checked account 3, so the warning may come back in this tab. **Do you want the same change there?** I recommend yes.', 'I haven'], // 677344bf
    ['1. In LookMac\'s tab: may MX5 delete its 3.85 GB?\n2. Here: may I delete 210 MB of old copies? It says they can go.', '2. Here'], // 09f27027
  ];
  for (const [m, ask] of real) {
    const r = classifyStop(stop(`${m}\n\nThe tests run.\n\nStatus: waiting on CI`, task), [human()]);
    assert.deepEqual([r.state, r.reason, r.ask && r.ask.startsWith(ask)], ['needs-you', 'raised', true], m);
  }
  const none = [
    '1. **Is anything on my side waiting for the look lane?** No. Your list is back on the PC.\n2. **Does anyone need this Mac quiet?** Not me: nothing heavy runs.', // 6c66107c
    '- **Is it the same car?** I\'m repeating the main road tests.', // 556d1acd
    'MX5 is building both versions. After the review you\'ll see them side by side, with one question: which lamp? MX5 and I would put the ribbed one on.', // 7aec69e2
    '1. **Replays, in PhysicsLink\'s tab:** should every reset start a fresh world? I recommend yes.', // 677344bf
    '**Question for you, answer in the new tab:** do cones still go through the car? Try standing ones.', // 8829b979
    '1. **Cones and posts:** do cones still go through the car? Answer in the "Test ground props" tab.', // 6c66107c
    '1. The dialog says "Delete 24 folders?" now.',
  ];
  for (const m of none) assert.equal(mark(`${m}\n\nThe tests run.\n\nStatus: waiting on CI`, [human()], task), 'waiting/background', m);
  // Sessions that never wrote a status line: near the end of the reply only.
  for (const [m] of real.slice(0, 2)) {
    assert.equal(mark(`${m}\n\nThe tests run.`, [human()], task), 'needs-you/undeclared', m);
    assert.equal(mark(`${m}\n\n${'The tests run. '.repeat(50)}`, [human()], task), 'waiting/background', m);
  }
});

test('"waiting on" with nothing asked is not marked', () => {
  for (const m of [
    'Pushed. The tests run.',
    'Is it the cache? Yes, and it is fixed.\n\nThe tests run.',
    'He asked for this in his report:\n\n> Why is it still slow?', // quoted text
    'The reviewer\'s last line was "Should this ship?"',
    'Its button now says \u201cShip it?\u201d',
    'The dialog text is `Delete 24 folders?`',
    'The prompt it prints:\n\n```\nDelete 24 folders? I recommend yes.\n```',
    'The prompt it prints:\n\n~~~\n\u2753 Delete 24 folders?\n~~~',
    'The page is http://localhost:3035/tar/?map=tsabuka',
  ]) assert.equal(mark(`${m}\n\nStatus: waiting on CI`, [human()], task), 'waiting/background', m);
  // A question with a quoted word in it is still one.
  for (const m of ['Should the button say "Ship it"?', 'Rename it to `done?`, or keep it?']) {
    assert.equal(mark(`${m}\n\nStatus: waiting on CI`, [human()], task), 'needs-you/raised', m);
  }
});

test('a question he is asked in another tab does not mark this one', () => {
  // 1f347cc2, 2026-12-27 15:34: "waiting on ..." is also for a tab that needs him elsewhere, and says where.
  const roof = "The next steps need answers from you, which LookMac collects in their tab.\n\n2. **Should the roof be matte black?** I'd say yes, in the lighter grey.";
  for (const on of ["your answers in LookMac's tab", "your answer about the livery design, in LookMac's tab", "your two answers in LookMac's tab", "the review; your two answers go in LookMac's tab"]) {
    assert.equal(mark(`${roof}\n\nStatus: waiting on ${on}`, [human()], task), 'waiting/background', on);
  }
  // 6ca5d2a0, 2026-12-27 14:14: one of them is asked here.
  assert.equal(mark("**One question for you here:** may I go through the 2.6 GB? I'd say yes.\n\nStatus: waiting on your answers in the LookMac tab and on the Pixel", [human()], task), 'needs-you/raised');
  // The wait names a tab, the question is this tab's own (06068778, 2026-12-27 15:31).
  assert.equal(mark("**Your pick, whenever you read the page:** front A or B?\n\nStatus: waiting on LookMac (your yes on the wheels goes in LookMac's tab)", [human()], task), 'needs-you/raised');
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
    const { ask } = classifyStop(stop(`${line}\n\nThe build runs.\n\nStatus: ${status}`, task), []);
    assert.equal(ask, '**Do you want me to make the same change there?** I recommend yes.');
    assert.ok(line.includes(ask));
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

// ---- taking a question back ----

const PIXEL = '**Question for you: are you using the Pixel at the moment?**\n- **If yes:** tell me, and I\u2019ll pause the line.\n- **If no:** the checks go on by themselves.\n\nStatus: needs you';
const asked = (text = PIXEL) => [human(), said(text), stopped(), peerWake()];
const LANES = 'TestsLane is trying once more now.';

test('parseStatus: "Settled" and "Can wait" count on a line of their own, outside a code block', () => {
  const p = parseStatus('It passed.\n\nSettled: are you using the Pixel?\n\nStatus: waiting on CI');
  assert.deepEqual([p.settled, p.canWait, p.body], ['are you using the Pixel?', '', 'It passed.']);
  const both = parseStatus('It passed.\n**Settled:** the Pixel\n`Can wait: your lap`\n**Status: done**');
  assert.deepEqual([both.settled, both.canWait, both.body], ['the Pixel', 'your lap', 'It passed.']);
  // First in the reply, or in a text the session writes while it works.
  for (const m of ['Settled: the Pixel.\nIt passed.\n\nStatus: done', 'Settled: the Pixel.\nIt passed.', 'It passed.\n\n```\nnpm test\n```\nSettled: the Pixel.']) {
    assert.match(parseStatus(m, true).settled, /^the Pixel/, m);
    assert.doesNotMatch(parseStatus(m, true).body, /Settled/, m);
  }
  // A session that never wrote a status line doesn't know the lines (review, 2026-12-27).
  assert.deepEqual(parseStatus('Settled: the flaky test, it was the clock.'), { status: '', what: '', settled: '', canWait: '', body: 'Settled: the flaky test, it was the clock.' });
  assert.equal(parseStatus('Run ```npm test``` first.\nSettled: the Pixel\n\nStatus: done').settled, 'the Pixel', 'code inside a line opens no block');
  for (const m of [
    '```\nSettled: the Pixel\n```\n\nStatus: done', // in a code block
    'All three are settled:\n1. The list stays.\n\nStatus: done',
    'Settled:\n\nStatus: done', // says nothing
    'Write "Settled: the Pixel" above it.\n\nStatus: done',
    '"Settled: <the question>"\nSettled: <the question>\n\nStatus: done', // the reminder, quoted
    '````\n```\nSettled: the Pixel\n```\nSettled: the Pixel\n````\n\nStatus: done',
    '~~~\nSettled: the Pixel\n~~~\n\nStatus: done',
    '```\nSettled: the Pixel\n\nStatus: done', // never closed
    'Settled: not yet, I still need your call on the colour.\n\nStatus: done',
    'Can wait: no, I need this first.\n\nStatus: done',
    'Can wait: no\n\nStatus: done',
  ]) assert.deepEqual([parseStatus(m).settled, parseStatus(m).canWait], ['', ''], m);
});

test('a settled question clears the mark, then and at every later stop', () => {
  // 6ca5d2a0, 2026-12-26 17:48 to 18:48: 16 replies in a row kept the Pixel question.
  const back = `${LANES}\n\nSettled: whether you used the Pixel. It was our own script.\nStatus: waiting on TestsLane's phone check`;
  const r = classifyStop(stop(back), asked());
  assert.deepEqual([r.state, r.openAsk, r.ask], ['waiting', undefined, undefined]);
  assert.equal(mark(back.replace(/waiting on .*$/, 'done'), asked()), 'done/declared');
  const turn = [...asked(), said(back), stopped(), taskWake()];
  for (const m of ['CarParts has the phone now.\n\nStatus: waiting on CarParts', 'All nine are done with it.\n\nStatus: done']) {
    assert.notEqual(classifyStop(stop(m), turn).state, 'needs-you', m);
  }
});

test('"Can wait" leaves the mark on', () => {
  // Sessions wrote it from 3.12.0 to 3.12.1, when it took the mark off. He wants one sign for every open question.
  const lap = '1. **Drive a lap beside the ghost.** How does it feel, and does anything about it bother you?\n\nStatus: needs you';
  const waits = 'The tests run.\n\nCan wait: your lap beside the ghost\nStatus: waiting on my tests';
  const r = classifyStop(stop(waits), asked(lap));
  assert.deepEqual([r.state, r.openAsk], ['needs-you', true]);
  assert.match(r.ask, /How does it feel/, 'the question itself, so the button leads to it');
  const turn = [...asked(lap), said(waits), stopped(), taskWake()];
  for (const m of ['They pass.\n\nStatus: waiting on the review', 'They pass.\n\nStatus: done']) assert.match(classifyStop(stop(m), turn).ask, /How does it feel/, m);
  // Said between two tool calls it changes nothing either.
  assert.equal(mark('They pass.\n\nStatus: waiting on the review', [...asked(lap), said('Can wait: the lap'), said('The tests run.')]), 'needs-you/stop');
  // The question stood in the same reply, in words that don't look like one.
  const own = classifyStop(stop('For the wheel I need the lock angle and the shifter.\n\nCan wait: the two wheel answers\nStatus: waiting on CI', task), [human()]);
  assert.deepEqual([own.state, own.ask], ['needs-you', 'the two wheel answers']);
  assert.equal(mark('Done.\n\nStatus: waiting on CI', [human(), said(waits), stopped(), human('it feels fine')], task), 'waiting/background', 'answered');
});

test('without the line, or with it in a code block, the question stays', () => {
  for (const m of [
    `${LANES}\n\nStatus: waiting on TestsLane`,
    `You can ignore my question about the phone.\n\nStatus: waiting on TestsLane`, // 887bafdc 17:54
    `${LANES}\n\n\`\`\`\nSettled: the Pixel\n\`\`\`\n\nStatus: waiting on TestsLane`,
  ]) {
    const r = classifyStop(stop(m), asked());
    assert.deepEqual([r.state, r.reason, r.openAsk], ['needs-you', 'stop', true], m);
    assert.match(r.detail, /are you using the Pixel/);
  }
});

test('a question settled while the session works stays settled at the end of that turn', () => {
  // b494ed52 and 4a1a6767, 2026-12-27: he had answered in another tab, and the mark stayed for the whole turn.
  const early = (text) => [...asked(), said(text), said('The pictures are drawn.')];
  const now = 'Both are in.\n\nStatus: waiting on the review';
  assert.equal(mark(now, early('Settled: the Pixel. He told LookMac.\n\nNow the pictures.')), 'waiting/said');
  assert.equal(mark(now.replace(/waiting on .*/, 'done'), early('Settled: the Pixel')), 'done/declared');
  // With this stop's own reply already in the transcript, and at every later stop.
  const turn = [...early('Settled: the Pixel'), said(now), stopped(), taskWake()];
  assert.equal(mark(now, turn.slice(0, -2)), 'waiting/said');
  assert.equal(mark('CI is green.\n\nStatus: waiting on Lily', turn), 'waiting/said');
  // A question in the text before a tool call is still no question to him.
  assert.equal(mark(now, early('Settled: the Pixel\n\nWhy is the rim dark?')), 'waiting/said');
  // Asked again after it: open.
  assert.equal(mark('Are you using the Pixel now?\n\nStatus: needs you', early('Settled: the Pixel')), 'needs-you/stop');
  assert.equal(mark(now, early('It was our own script.')), 'needs-you/stop', 'only the line counts');
});

test('a "Can wait" line between tool calls opens no question of its own', () => {
  const turn = [human(), said('Plan:\nCan wait: the README screenshots'), said('Built.')];
  assert.equal(mark('Built.\n\nStatus: done', turn), 'done/declared');
  // With one open before, "one settled, one can wait" still holds.
  const r = classifyStop(stop('Built.\n\nStatus: waiting on CI'), [...two(), said('Settled: the Pixel\nCan wait: the 24 folders')]);
  assert.deepEqual([r.state, r.ask], ['needs-you', 'the 24 folders']);
});

test('sessions without status lines are marked as before the lines existed', () => {
  const turn = [human(), said('Shall I push?'), stopped(), taskWake()];
  assert.equal(mark('Tests pass.\nSettled: the flaky test, it was the clock.', turn, task, { openAsk: true }), 'needs-you/stop');
  assert.equal(mark('Built.\nCan wait: the README screenshots.', [human()], task), 'waiting/background');
});

test('a reply that settles one question and asks a new one needs him', () => {
  const r = classifyStop(stop('Shall I open a session for the fix?\n\nSettled: the Pixel\nStatus: needs you'), asked());
  assert.deepEqual([r.state, r.detail], ['needs-you', 'Shall I open a session for the fix?']);
  // "done" over a new question is still raised.
  assert.equal(mark('Shall I open a session for the fix?\n\nSettled: the Pixel\nStatus: done', asked()), 'needs-you/raised');
});

test('a question asked after the settled one counts again', () => {
  const turn = [...asked(), said(`${LANES}\n\nSettled: the Pixel\nStatus: waiting on TestsLane`), stopped(), taskWake(),
    said('May I delete the 24 folders?\n\nStatus: needs you'), stopped(), taskWake()];
  const r = classifyStop(stop('CI is green.\n\nStatus: waiting on Lily'), turn);
  assert.deepEqual([r.state, r.detail], ['needs-you', 'May I delete the 24 folders?']);
});

test('the newest open question is the one shown', () => {
  // 1b93a757, 2026-12-26 15:33: showed the skirts question he had answered in another tab, not the one from 15:29.
  const turn = [human(), said('Should CarParts make the skirts again? I recommend yes.\n\nStatus: needs you'), stopped(), peerWake(),
    said('May I close the FCTuning tab?\n\nStatus: needs you'), stopped(), peerWake()];
  assert.equal(classifyStop(stop('The rims are under way.\n\nStatus: waiting on the lanes'), turn).detail, 'May I close the FCTuning tab?');
});

test('a question older than what the hook reads of the transcript stays open', () => {
  // 677344bf and 6 more tabs, 2026-12-26: past 8 MB of work the asking reply was out of reach, and 49 replies went quiet.
  const cut = [{ ...said('The laps run.\n\nStatus: waiting on the laps'), timestamp: '2026-12-26T15:00:00Z' }, stopped(), taskWake()];
  const now = 'The laps are in.\n\nStatus: waiting on the review';
  const open = { declares: true, openAsk: true, ask: 'Is that fine?' };
  const r = classifyStop(stop(now), cut, open);
  assert.deepEqual([r.state, r.detail, r.openAsk], ['needs-you', 'Is that fine?', true]);
  // 3.12 kept some open without a mark. They are unanswered too.
  for (const old of [{ ask: 'Is that fine?' }, { ask: 'Is that fine?', asks: [{ text: 'Is that fine?', holds: false }] }]) {
    const w = classifyStop(stop(now), cut, { declares: true, ...old });
    assert.deepEqual([w.state, w.ask, w.openAsk], ['needs-you', 'Is that fine?', true]);
  }
  // Settled now or in a reply it can still read, handed off, or answered by him: gone.
  assert.equal(classifyStop(stop(now.replace('Status', 'Settled: that\nStatus')), cut, open).ask, undefined);
  const settled = [said('Fine.\n\nSettled: that\nStatus: waiting on the laps'), stopped(), taskWake()];
  assert.equal(mark(now, settled, {}, open), 'waiting/said');
  assert.equal(mark(now, cut, {}, { ...open, handedOff: Date.parse('2026-12-26T15:10:00Z') }), 'waiting/said');
  assert.equal(mark(now, cut, {}, { ...open, handedOff: Date.parse('2026-12-26T09:00:00Z') }), 'needs-you/stop', 'maybe asked since');
  assert.equal(mark(now, [human('yes'), ...cut], {}, open), 'waiting/said');
});

// ---- more than one open question (review, 2026-12-27) ----

const FOLDERS = 'May I delete the 24 folders?\n\nStatus: needs you';
const two = () => [...asked(), said(FOLDERS), stopped(), taskWake()];
const texts = (r) => (r.asks || []).map(q => q.text.replace(/\*/g, ''));

test('every open question is kept, so the reminder can name them all', () => {
  const r = classifyStop(stop('CI is green.\n\nStatus: waiting on Lily'), two());
  assert.deepEqual(texts(r), ['Question for you: are you using the Pixel at the moment?', 'May I delete the 24 folders?']);
  // Asked again in the same words it is one question.
  assert.equal(classifyStop(stop(FOLDERS), two()).asks.length, 2);
  // One line speaks for all of them.
  assert.equal(classifyStop(stop('Gone.\n\nSettled: both\nStatus: waiting on Lily'), two()).asks, undefined);
});

test('one settled and one that can wait: the second stays open', () => {
  for (const lines of ['Settled: the Pixel\nCan wait: may I delete the 24 folders?', 'Can wait: may I delete the 24 folders?\nSettled: the Pixel']) {
    const m = `It was our script.\n\n${lines}\nStatus: waiting on CI`;
    const r = classifyStop(stop(m), two());
    assert.deepEqual([r.state, r.asks.length, r.ask], ['needs-you', 1, 'may I delete the 24 folders?'], lines);
    const later = classifyStop(stop('CI is green.\n\nStatus: done'), [...two(), said(m), stopped(), taskWake()]);
    assert.deepEqual([later.state, later.reason, later.detail], ['needs-you', 'stop', 'may I delete the 24 folders?'], lines);
  }
});

test('"Settled: nothing" and "Can wait: none" say nothing', () => {
  assert.equal(mark('CI runs.\n\nSettled: nothing yet\nStatus: waiting on CI', asked()), 'needs-you/stop');
  assert.equal(mark('All merged.\n\nCan wait: none\nStatus: done', [human()]), 'done/declared');
});

test('a question above "waiting on your answer" is marked, also when it stands elsewhere in the reply', () => {
  for (const on of ['your answer', 'you', 'your go, then I merge', 'your answer to the request on your phone']) {
    const m = `Should I push to main?\n\nStatus: waiting on ${on}`;
    const r = classifyStop(stop(m, task), [human()]);
    assert.deepEqual([r.state, r.reason, r.detail], ['needs-you', 'raised', 'Should I push to main?'], on);
    assert.equal(mark('CI is green.\n\nStatus: waiting on Lily', [human(), said(m), stopped(), taskWake()], task), 'needs-you/stop', on);
  }
});

test('past what the hook reads, a newer question joins the older one', () => {
  const old = { text: 'May I delete the 24 folders?', holds: true };
  const opts = { declares: true, openAsk: true, ask: old.text, asks: [old] };
  const turn = [said('Keep the soft version? I recommend yes.\n\nStatus: waiting on the tests'), stopped(), taskWake()];
  const r = classifyStop(stop('Tests pass.\n\nStatus: waiting on CI'), turn, opts);
  assert.deepEqual([r.state, r.detail], ['needs-you', 'Keep the soft version? I recommend yes.']);
  assert.deepEqual(texts(r), [old.text, 'Keep the soft version? I recommend yes.']);
});

test('an unreadable transcript does not close a question', () => {
  const r = classifyStop(stop('All merged.\n\nStatus: done'), [], { declares: true, openAsk: true, ask: 'Is that fine?', asks: [{ text: 'Is that fine?', holds: true }] });
  assert.deepEqual([r.state, r.detail], ['needs-you', 'Is that fine?']);
});

test('a fresh session that took the work over asks the question again', () => {
  // All 12 "done" replies marked by an older question on 2026-12-26 were handoffs, confirmed 8 to 22 s before.
  const at = (iso, e) => ({ ...e, timestamp: iso });
  const turn = [human(), said('May I commit the list?\n\nStatus: needs you'), at('2026-12-26T11:41:00Z', stopped()), taskWake()];
  const bye = 'Handed off to a fresh tab. It will ask you again.\n\nStatus: done';
  const ms = (iso) => Date.parse(iso);
  assert.equal(mark(bye, turn, {}, { handedOff: ms('2026-12-26T12:09:06Z') }), 'done/declared');
  assert.equal(mark(bye, turn, {}, { handedOff: ms('2026-12-26T09:00:00Z') }), 'needs-you/stop', 'asked after the handoff');
  assert.equal(mark(bye, turn), 'needs-you/stop', 'no handoff');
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

test('an ok to close the tab is not something he has to do', () => {
  // 2026-12-29: "Nothing else is open here." under this line showed needs-you until he asked about it 18 hours later.
  const offer = "Nothing else is open here. Reply ok and I'll close this session.";
  for (const l of ['ok to close this tab', 'your ok to close this session', 'okay to close the tab.']) assert.equal(mark(`${offer}\n\nStatus: needs you: ${l}`), 'done/declared', l);
  // Anything else in the line, a question above it or an older one keeps the mark.
  for (const l of ['guard on the Windows PC too (yes or no), and ok to close this tab', 'ok to close PR #12', 'ok to close this tab and push', 'ok to delete this session']) assert.equal(mark(`${offer}\n\nStatus: needs you: ${l}`), 'needs-you/stop', l);
  assert.equal(mark(`${offer}\n\nStatus: needs you`), 'needs-you/stop');
  assert.equal(mark(`1. Do you want it on the PC too?\n\n${offer}\n\nStatus: needs you: ok to close this tab`), 'needs-you/raised');
  assert.equal(mark(`${offer}\n\nStatus: needs you: ok to close this tab`, [human(), said('Pick one.\n\nStatus: needs you: A or B'), stopped(), peerWake()]), 'needs-you/stop');
});
