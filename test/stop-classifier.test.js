const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyStop, pendingMail, entryOrigin, asksUser, CLOSE_PHRASE } = require('../lib/stop-classifier');

const human = (text = 'do the thing') => ({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
const peerWake = () => ({ type: 'user', isMeta: true, origin: { kind: 'peer', from: 'agent-chat' }, message: { role: 'user', content: 'AGENT CHAT INBOX NOTIFICATION. ...' } });
const taskWake = () => ({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'task-notification' }, prompt: '<task-notification>...' } });
const post = (input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__agent-chat__post', input }] } });
const stop = (msg, extra = {}) => ({ hook_event_name: 'Stop', last_assistant_message: msg, background_tasks: [], session_crons: [], ...extra });

test('pending background task means waiting, with its description', () => {
  const r = classifyStop(stop('started', { background_tasks: [{ type: 'shell', status: 'running', description: 'Run sleep 40' }] }), []);
  assert.deepEqual(r, { state: 'waiting', reason: 'background', detail: 'Run sleep 40' });
});

test('a scheduled cron alone means waiting', () => {
  const r = classifyStop(stop('later', { session_crons: [{ id: 'c1', prompt: 'check CI' }] }), []);
  assert.equal(r.state, 'waiting');
  assert.equal(r.reason, 'background');
});

test('background beats the close phrase', () => {
  const r = classifyStop(stop(`All set, CI still running. ${CLOSE_PHRASE}.`, { background_tasks: [{ description: 'x' }] }), []);
  assert.equal(r.state, 'waiting');
});

test('direct agent-chat post in this turn means waiting on that peer', () => {
  const r = classifyStop(stop('Posted, waiting.'), [human(), post({ room: 'r', from: 'me', to: 'tr-session', message: 'hi' })]);
  assert.deepEqual(r, { state: 'waiting', reason: 'peer', detail: 'reply from tr-session' });
});

test('a broadcast post (no to) does not count as waiting', () => {
  const r = classifyStop(stop('Posted.'), [human(), post({ room: 'r', from: 'me', message: 'fyi all' })]);
  assert.equal(r.state, 'needs-you');
});

test('a fyi direct post does not count as waiting (it wakes nobody)', () => {
  const r = classifyStop(stop('Posted.'), [human(), post({ room: 'r', from: 'me', to: 'x', fyi: true, message: 'fyi' })]);
  assert.equal(r.state, 'needs-you');
});

test('the peer replied after the post: the wait is over', () => {
  const r = classifyStop(stop('Converged, here is the summary.'), [human(), post({ to: 'tr' }), peerWake()]);
  assert.equal(r.state, 'needs-you');
});

test('post, then a background-agent wake, still waiting on the peer', () => {
  const r = classifyStop(stop('Agent done, still waiting on tr.'), [human(), post({ to: 'tr' }), taskWake()]);
  assert.equal(r.state, 'waiting');
  assert.equal(r.reason, 'peer');
});

test('post, peer reply, post again: waiting again', () => {
  const r = classifyStop(stop('Asked again.'), [human(), post({ to: 'tr' }), peerWake(), post({ to: 'tr' })]);
  assert.equal(r.state, 'waiting');
});

test('mail older than his last prompt still counts when the previous stop saved it', () => {
  const turn = [human('b')];
  const mail = pendingMail(turn, [{ id: 't0', to: 'tr' }]);
  const r = classifyStop(stop('Done here.'), turn, { mail });
  assert.deepEqual(r, { state: 'waiting', reason: 'peer', detail: 'reply from tr' });
});

test('the close phrase means done, tolerant of curly apostrophe and case', () => {
  assert.equal(classifyStop(stop("All clean. Reply ok and I'll close this session."), []).state, 'done');
  assert.equal(classifyStop(stop('All clean. reply OK and I’ll close this session.'), []).state, 'done');
  assert.equal(classifyStop(stop("All clean. Reply ok and I'll close this session."), []).reason, 'close-phrase');
});

test('a plain finished turn is needs-you, detail is its first non-empty line', () => {
  const r = classifyStop(stop('\n\nHere is the result.\nMore lines.'), []);
  assert.deepEqual(r, { state: 'needs-you', reason: 'stop', detail: 'Here is the result.' });
});

test('missing or malformed fields fall through to needs-you instead of throwing', () => {
  assert.equal(classifyStop({}, undefined).state, 'needs-you');
  assert.equal(classifyStop({ background_tasks: 'nope', session_crons: null, last_assistant_message: 5 }, [null, 7]).state, 'needs-you');
});

test('detail is capped', () => {
  const r = classifyStop(stop('x'.repeat(500)), []);
  assert.ok(r.detail.length <= 120);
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

test('a question for him beats a running background task (he decided: ask beats wait)', () => {
  const r = classifyStop(stop('Lily requested changes on #183.\nHer major point needs your call.', { background_tasks: [{ description: 'Watch CI' }] }), []);
  assert.deepEqual(r, { state: 'needs-you', reason: 'stop', detail: 'Her major point needs your call.', openAsk: true });
});

test('a question for him beats waiting on a peer', () => {
  const r = classifyStop(stop('Screens are built.\n\n**Your call:** should I go ahead with the browser shots now?'), [human(), post({ to: 'tr' })]);
  assert.equal(r.state, 'needs-you');
  assert.equal(r.detail, '**Your call:** should I go ahead with the browser shots now?');
});

test('a question plus the close phrase is needs-you: he still has to answer', () => {
  const r = classifyStop(stop(`Should I push now, or hold it?\n${CLOSE_PHRASE}.`), []);
  assert.equal(r.state, 'needs-you');
});

test('asksUser: question lines and direct asks near the end', () => {
  assert.equal(asksUser('Done.\nShould I push?'), true);
  assert.equal(asksUser('Done.\n1. **Store builds:** should I write the handoff?**'), true);
  assert.equal(asksUser('Done. I need your go to commit.'), true);
  assert.equal(asksUser('Still waiting on you: the round 1 questions.'), true);
  assert.equal(asksUser('**Decision for you:** A or B'), true);
  assert.equal(asksUser('Open question: which port'), true);
});

test('asksUser: the close phrase, early questions and code are not asks', () => {
  assert.equal(asksUser(`All merged. ${CLOSE_PHRASE}.`), false);
  assert.equal(asksUser('Waiting for the machine load to drop before running the build.'), false);
  assert.equal(asksUser('Why did it fail? The cache was stale.\n' + 'Fixed and verified, tests pass.\n'.repeat(40)), false);
  assert.equal(asksUser('Run this:\n```\nfoo --help?\n```\nThat is all.'), false);
  assert.equal(asksUser(''), false);
  assert.equal(asksUser(undefined), false);
});

test('real ending: numbered "? I recommend yes." questions plus a Tip block beat a running viewer server', () => {
  const msg = require('fs').readFileSync(require('path').join(__dirname, 'fixtures', 'stop-ending-recommend-questions.txt'), 'utf8');
  const r = classifyStop(stop(msg, { background_tasks: [{ description: 'Start the viewer server on 127.0.0.1:3029 again' }] }), []);
  assert.equal(r.state, 'needs-you');
  assert.equal(r.reason, 'stop');
  assert.match(r.detail, /^3\. Once round 1 is through the pipeline/);
});

test('asksUser: a question followed only by a recommendation', () => {
  assert.equal(asksUser('Done.\n1. Can I go ahead? I recommend yes.'), true);
  assert.equal(asksUser('Done.\n1. Can I go ahead? I\'d recommend yes, because it is cheap.'), true);
  assert.equal(asksUser('Done.\n2. Port 3029 or 3030? (Recommended: 3029)'), true);
  assert.equal(asksUser('Done.\n2. Port 3029 or 3030? Recommended: 3029.'), true);
  assert.equal(asksUser('Done.\n2. Port 3029 or 3030? **Rec:** 3029'), true);
  assert.equal(asksUser('Done.\n2. Port 3029 or 3030? My pick: 3029.'), true);
  assert.equal(asksUser('Done.\n2. Port 3029 or 3030? I suggest 3029.'), true);
});

test('asksUser: a trailing Tip block neither hides the questions nor counts as one', () => {
  const qs = 'Built it.\n\n**Questions**\n1. Ship it now? I recommend yes.\n';
  const tip = '\n---\n**Tip:** ' + 'you could paste the exact view next time, which saves a guess. '.repeat(8);
  assert.equal(asksUser(qs + tip), true);
  assert.equal(asksUser('All tests pass and the build is clean.\n\n---\n**Tip:** why not try "rec" next time?'), false);
});

test('asksUser: a bare Questions / Decisions header in the tail', () => {
  assert.equal(asksUser('Built it.\n\n**Questions**\n1. Pick the port. I lean to 3029.'), true);
  assert.equal(asksUser('Built it.\n\n## Questions\n- port number, 3029 by default'), true);
  assert.equal(asksUser('Built it.\n\nDecision needed:\nA or B, I lean A.'), true);
  assert.equal(asksUser('Built it.\n\n**Decisions**\n1. Port: 3029 or 3030.'), true);
});

test('asksUser: grilling-skill markers', () => {
  assert.equal(asksUser('❓ **Q1** - **Port**: which port should the viewer use. Options are 3029 and 3030.\n\n➡️ 3029, it is free.'), true);
  assert.equal(asksUser('Context first.\n\n**Q2** - **Branch**: worktree or same checkout.\n\n➡️ Worktree.'), true);
});

test('asksUser: recommendations and headers outside a question are not asks', () => {
  assert.equal(asksUser('Fixed it. I recommend restarting VS Code so the hook reloads.'), false);
  assert.equal(asksUser('Why did it fail? The cache was stale. Fixed and verified.'), false);
  assert.equal(asksUser('Done.\n\n**Questions answered**\n- port: 3029 (you picked it)'), false);
  assert.equal(asksUser('Next ➡️ deploy runs after CI, nothing needed from you.'), false);
});

test('asksUser: replay false positives stay quiet (Q references, quoted "your turn")', () => {
  assert.equal(asksUser('Q2 and Q3 noted: logs stay off the PC for now.\n\nOnce 032 is back, I will bring the list.'), false);
  assert.equal(asksUser('**Q4, done, and it failed again** with the same error.'), false);
  assert.equal(asksUser('One refusal came from my test prompt ("join, then end your turn"), which Codex misread.'), false);
});

test('asksUser: earlier questions still open', () => {
  assert.equal(asksUser('Built the page.\n\nQ1 to Q11 from my last message are still open.'), true);
  assert.equal(asksUser('Built the page.\n\nThe two questions above are still open.'), true);
  assert.equal(asksUser('Built the page. PR #12 is still open.'), false);
});

// Real closing messages (2026-11-19) that list open loops needing his go. He
// wants these marked needs-you: a merge or install he misses is lost work.
// Done (the close mark) only when the session needs nothing more from him.
test('"needs your go" beats the close phrase, even in an open-loops list', () => {
  const endings = [
    'Everything here is done: the classifier fix is merged and nothing is pushed. The only open item is still installing a new VSIX so your live sessions get the fix, and that needs your go.',
    'Committing that snapshot, marking the PRs ready, merging and removing the worktrees each still need your go.\n\n**Status:** I removed the test folders.',
    '2. Install the VSIX. Each needs your go. You upload to the Marketplace yourself.\n\n**Cleaned up:** the temporary hook.',
    '3. The git guard wouldn\'t let me delete it without your go. Say "delete it" if you want it gone.\n4. Check the lost-drafts session\'s own tab for its result.',
    '**Open loops**, all waiting on the PC:\n- Switching your live Mac files to the published versions. This changes how the pressure row looks, so it needs your go.',
  ];
  for (const e of endings) {
    const r = classifyStop(stop(`${e}\n\n${CLOSE_PHRASE}.`), []);
    assert.equal(r.state, 'needs-you', e);
    assert.equal(r.reason, 'stop');
  }
});

test('a grilling question plus the close phrase is still needs-you', () => {
  const r = classifyStop(stop(`Done.\n\n❓ **Q1** - Merge now\n➡️ yes\n\n${CLOSE_PHRASE}.`), []);
  assert.equal(r.state, 'needs-you');
});

test('without the close phrase, "needs your go" is still an ask', () => {
  assert.equal(classifyStop(stop('Built. Pushing it needs your go.'), []).state, 'needs-you');
});

// Done endings beyond the close phrase (2026-11-24). Explicit phrases only,
// in the last 2 non-empty lines, and no ask anywhere in the message.
const done = (msg) => classifyStop(stop(msg), []);

test('done endings: self-close, nothing open, safe to close, handoff', () => {
  for (const msg of [
    'Cleaned up the worktree.\n\nThis tab closes when this reply ends.',
    'Release is live.\n\nNothing else is open: 2.1.323 is verified. This tab closes when this turn ends.',
    'Removed the mocks.\nThis session closes when this turn ends.',
    'This tab closes when this reply finishes.',
    'Done. This tab closes as soon as this message ends.',
    'All committed.\n\nNo open loops left in this session.',
    'Docs updated.\n\nNothing is left open here.',
    'The sleep finished with exit code 0. Nothing else is pending.',
    'Safe to close. Nothing is open from this session.',
    'Everything is saved in docs/, so this session is safe to close.',
    'Handed off to a fresh tab.\n/Users/dimokol/.claude-shared/state/handoffs/2026-11-24-1200-abc.md',
    'I handed off to a new tab, and this session closes when this turn ends.',
  ]) {
    assert.deepEqual(done(msg).state, 'done', msg);
    assert.equal(done(msg).reason, /handed off/i.test(msg) ? 'handoff' : 'done-phrase', msg);
  }
});

test('done endings: a trailing path or Tip block does not push the phrase out', () => {
  assert.equal(done('Work saved.\n\nNothing is left open here.\n\n---\n**Tip:** say what you want first.').state, 'done');
  assert.equal(done('Nothing is open on my side.\n/Users/dimokol/x/report.md').state, 'done');
});

test('done endings: detail is the line with the phrase', () => {
  assert.equal(done('Long report first.\n\nThis tab closes when this reply ends.').detail, 'This tab closes when this reply ends.');
});

test('done endings: the phrase must be in the last 2 lines', () => {
  assert.equal(done('This tab is safe to close once the new session posts.\n1. Storage\n2. Full Disk Access\n3. spawn-session').state, 'needs-you');
  assert.equal(done('```\nprompt: tell him the old tab is safe to close\n```\nThis prompt covers only my session.').state, 'needs-you');
});

test('done endings: any ask anywhere in the message blocks done', () => {
  for (const msg of [
    '**For you to decide:** I can add one line to your CLAUDE.md.\n\nThis session closes when this turn ends.',
    'All saved, safe to close.\n\n**One ask:** paste what you sent to Ada.',
    'Should I also delete the branch?\n\nA lot more text here.\n'.padEnd(900, 'x') + '\nNothing else is open.',
    'Whether to ship is your call.\nNothing else is open.',
    'The merge is up to you.\nNo open loops.',
    'The PRs still need your go. This session is safe to close.',
    'Still waiting for your review of #12.\nNothing is left open here.',
    'Decide: A or B.\nNothing else is open.',
    // Replay 2026-11-24: a sibling session still waited on him.
    'The design session still needs you to paste the resume command from my last message. Nothing else is open from this session, so you can close it.',
    'You still need to run the migration.\nNothing else is open.',
    'You\'ll have to approve the PR.\nNo open loops.',
  ]) assert.equal(done(msg).state, 'needs-you', msg);
});

test('done endings: an optional offer does not block done', () => {
  assert.equal(done('Cleanup finished. If you want more room, say the word and I\'ll ask that session.\nThe session is safe to close.').state, 'done');
  assert.equal(done('If you want, I can delete the remote branch later.\nNothing else is open.').state, 'done');
});

test('done endings: negations and plans are not done', () => {
  for (const msg of [
    'Not safe to close yet: the build is still running.',
    'It is not safe to close this tab.',
    'Once the PR merges, nothing is left open.\nI will report back.',
    'There are open loops left.',
    'Nothing is left open on the server side, but the client still fails.\nI need to look at the client next.',
  ]) assert.notEqual(done(msg).state, 'done', msg);
});

test('done endings: background work and a pending peer still win', () => {
  assert.equal(classifyStop(stop('Nothing else is open.', { background_tasks: [{ description: 'x' }] }), []).state, 'waiting');
  assert.equal(classifyStop(stop('Nothing else is open.'), [human(), post({ room: 'r', from: 'me', to: 'p', message: 'hi' })]).state, 'waiting');
});

test('the close phrase with nothing open beats unanswered mail (a report, not a wait)', () => {
  const entries = [human(), post({ to: 'harness-pc', message: 'Installed and running.' })];
  assert.equal(classifyStop(stop(`I removed my worktree. Nothing is left for me to do here. ${CLOSE_PHRASE}.`), entries).state, 'done');
  assert.notEqual(classifyStop(stop(`Once harness-pc confirms, ${CLOSE_PHRASE}.`), entries).state, 'done');
  assert.equal(classifyStop(stop(`Done. ${CLOSE_PHRASE}.`, { background_tasks: [{ description: 'x' }] }), entries).state, 'waiting');
});

// A false close mark (2026-12-04): a peer's tab sweep woke a session whose
// five buy questions were still unanswered. Its reply ended with the close
// phrase inside a conditional, the questions sat in the previous turn's
// message, and the last 600 characters had no "?", so the tab showed done.
const sweepReply = [
  'I told the Tsabuka lead to KEEP this tab, because the five buy questions for the So Stylized packs are still waiting on your answers. Nothing is running, and the study and the contact sheet are saved.',
  '',
  'I also posted the summary to `Look` in room pc-desk, now that the agent-chat hub responds again. The post went through, but the delivery list came back empty, so `Look` may not be in that room yet and I can\'t confirm it arrived.',
  '',
  'The main question is whether to buy the Unity version of So Stylized\'s whole environment library at €38.83 before the deal ends on 19 Dec at 06:59 Greek time. I recommend yes. The other four questions are at the end of my previous message.',
  '',
  'Once you\'ve answered, this tab is safe to close. Reply ok and I\'ll close this session.',
].join('\n');
const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const earlierQuestions = 'Study saved.\n\n**Questions for you:**\n\n1. Buy the Unity mega pack at €38.83 before 19 Dec? **Recommended: yes.**\n2. Also buy his Unreal sky and weather pack (€32.36)? **Recommended: no.**\n\nI\'ve committed nothing.';

test('close phrase after a conditional sentence is needs-you (the 2026-12-04 sweep reply)', () => {
  const r = classifyStop(stop(sweepReply), [human(), said(earlierQuestions), peerWake(), said(sweepReply)]);
  assert.equal(r.state, 'needs-you');
  assert.equal(r.reason, 'stop');
});

test('close phrase in a conditional is needs-you even with no earlier questions', () => {
  for (const msg of [
    `Once you've answered, this tab is safe to close. ${CLOSE_PHRASE}.`,
    `After you merge #12, ${CLOSE_PHRASE.toLowerCase()}.`,
    `As soon as the build is green, it's all done. ${CLOSE_PHRASE}.`,
    `If that looks right, ${CLOSE_PHRASE.toLowerCase()}.`,
    `When you've picked one, ${CLOSE_PHRASE.toLowerCase()}.`,
  ]) {
    assert.equal(classifyStop(stop(msg), []).state, 'needs-you', msg);
  }
});

test('an ask anywhere in the message blocks the close phrase, not only in the tail', () => {
  const msg = 'Two things for you.\n\n1. Should I merge #12 now? **Recommended: yes.**\n\n'
    + 'Cleanup notes, all done.\n'.repeat(40) + `\n${CLOSE_PHRASE}.`;
  assert.equal(classifyStop(stop(msg), []).state, 'needs-you');
});

test('unanswered questions from an earlier stop in the same turn block the close phrase', () => {
  const r = classifyStop(stop(`All saved. ${CLOSE_PHRASE}.`), [human(), said(earlierQuestions), peerWake(), said(`All saved. ${CLOSE_PHRASE}.`)]);
  assert.equal(r.state, 'needs-you');
  assert.match(r.detail, /Recommended: no/);
});

test('questions he already answered (a human prompt since) do not block the close phrase', () => {
  const r = classifyStop(stop(`Bought and logged. ${CLOSE_PHRASE}.`), [human('yes to all'), said(`Bought and logged. ${CLOSE_PHRASE}.`)]);
  assert.equal(r.state, 'done');
});

test('mid-turn narration before tool calls is not an earlier stop', () => {
  const r = classifyStop(stop(`Fixed. ${CLOSE_PHRASE}.`), [human(), said('Why did the test fail? Checking the cache.'), said(`Fixed. ${CLOSE_PHRASE}.`)]);
  assert.equal(r.state, 'done');
});

test('earlier unanswered questions also block a done phrase', () => {
  const r = classifyStop(stop('Nothing else is open.'), [human(), said(earlierQuestions), peerWake(), said('Nothing else is open.')]);
  assert.equal(r.state, 'needs-you');
});

test('a plain closing status with the close phrase is still done', () => {
  for (const msg of [
    `Merged #12 and removed the worktree. No open loops. ${CLOSE_PHRASE}.`,
    `**Done:** the fix is merged.\n**Cleaned up:** the temp server.\n\n${CLOSE_PHRASE}.`,
  ]) {
    assert.equal(classifyStop(stop(msg), [human(), said(msg)]).state, 'done', msg);
  }
});

// 2026-12-09: marks that mean what they say (docs: harness request "Tab icon states").
const stopMark = () => ({ type: 'system', subtype: 'stop_hook_summary' });
const result = (id, content, extra = {}) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...extra }] } });
const postAs = (id, to) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__agent-chat__post', input: { to } }] } });
const inbox = (id) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'mcp__agent-chat__inbox', input: {} }] } });

test('a question stays open across a peer or task wake-up', () => {
  for (const wake of [peerWake(), taskWake()]) {
    const turn = [human(), said('Built.\nShould I push?'), stopMark(), wake, said('Noted the reply.')];
    const r = classifyStop(stop('Noted the reply.', { background_tasks: [{ description: 'x' }] }), turn);
    assert.equal(r.state, 'needs-you');
    assert.equal(r.openAsk, true);
    assert.equal(r.detail, 'Should I push?');
  }
});

test('his prompt or an answered AskUserQuestion closes the earlier question', () => {
  const bg = { background_tasks: [{ description: 'x' }] };
  assert.equal(classifyStop(stop('On it.', bg), [human(), said('Should I push?'), stopMark(), human('yes'), said('On it.')]).state, 'waiting');
  const askTool = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] } };
  assert.equal(classifyStop(stop('On it.', bg), [human(), said('Should I push?'), stopMark(), askTool, result('q1', 'yes'), said('On it.')]).state, 'waiting');
});

test('narration before a wake-up that lands mid-turn is not an earlier question', () => {
  const turn = [human(), said('Why did it fail?'), taskWake(), said('Fixed, tests pass.'), stopMark()];
  assert.equal(classifyStop(stop('Fixed, tests pass.', { background_tasks: [{ description: 'x' }] }), turn).state, 'waiting');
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

test('an ending that waits on something else is quiet', () => {
  for (const msg of [
    'This session is still only waiting for the PC\'s report, which is queued until the PC is back on.',
    'The full suite passes on the BE head. Waiting for Lily\'s automatic approval.',
    'Still waiting on reviews.',
    'CI is running. I\'ll merge as soon as she approves.',
    'Typecheck passes. The tests are waiting for the machine load to drop.',
    '**Open loop:** this session stays open until the orchestrator says #20 is merged. Nothing gets merged without your go.',
  ]) assert.deepEqual([classifyStop(stop(msg), []).state, classifyStop(stop(msg), []).reason], ['waiting', 'said'], msg);
});

test('an ending that waits on him, or that we can\'t read, is needs-you', () => {
  for (const msg of [
    'I\'ll continue once you\'ve picked one.',
    'Waiting for your review.',
    'Waiting on CI. Tell me when the PC is on.',
    'Both PRs are open in your Brave.',
    'I put the handoff off and am waiting for your ok.',
    'Should I push?\n\n' + 'Notes on the build.\n'.repeat(60) + 'Waiting for CI.',
  ]) assert.equal(classifyStop(stop(msg), []).state, 'needs-you', msg);
});

test('his go in the past tense is not an ask', () => {
  for (const msg of [
    `ota-orchestrator merged it to dev at a6fa214 on your go.\n\nNo open loops on my side. ${CLOSE_PHRASE}.`,
    `It also told me to close, but closing needs your ok, not a peer's.\n\n${CLOSE_PHRASE}.`,
  ]) assert.equal(classifyStop(stop(msg), []).state, 'done', msg);
  for (const msg of ['Merging waits on your go.', 'I\'ll commit the folder with your go.']) assert.equal(classifyStop(stop(msg), []).state, 'needs-you', msg);
});

test('a question to him mid-line, or a "reply X", beats a wait', () => {
  const turn = [human(), postAs('p1', 'x')];
  for (const msg of [
    'Should I take them now, or wait until the dev domain exists? I\'d wait.',
    'Do you want to tune the pace now? If yes, tell me how.',
    'Or close a few idle tabs and reply "retry", and I\'ll open it.',
    'Two options above. Reply 1 or 2.',
  ]) assert.equal(classifyStop(stop(msg), turn).state, 'needs-you', msg);
  for (const msg of ['The milestone has an owner: the session PCDesk opened on your pick.', 'Nothing is waiting on this session.']) {
    assert.notEqual(classifyStop(stop(msg), []).openAsk, true, msg);
    assert.notEqual(classifyStop(stop(msg), []).state, 'waiting', msg);
  }
});

// Audit 2026-12-10: real endings a blind judge and he both read as "not on me".
test('real ending: "The wait is on X ... I\'ll merge and tell you here" is waiting, not needs-you', () => {
  const msg = 'Nothing from DeviceMailFix yet.\n\nThe wait is on DeviceMailFix confirming that the PC runs a release with `chat-cli.mjs`. When that arrives, I\'ll merge claude-setup PR #38 and tell you here.';
  assert.equal(classifyStop(stop(msg), [human()]).state, 'waiting');
});

test('real ending: "all wait until X finishes and #34 merges" is waiting', () => {
  const msg = 'It needs nothing more from me.\n\nThe rest is unchanged. The PC log study and Gaps 3 and 2 all wait until DeviceMailFix finishes and #34 merges.';
  assert.equal(classifyStop(stop(msg), [human()]).state, 'waiting');
});

test('real ending: a peer that "will then ask for your go" is not this session asking', () => {
  const msg = 'I told PCDesk the Mac and hub are done, but the PC is offline, so the message is queued. PCDesk will then ask for your go on the PC install in its tab.\n\nOnce the PC install is committed, I\'ll send its release id to the Mac session that merges claude-setup PR #38. That session is waiting for it.';
  const r = classifyStop(stop(msg), [human(), post({ to: 'PCDesk', message: 'Mac done' })]);
  assert.equal(r.state, 'waiting');
});

test('a spawned session that "asks your go before each commit" does not block the close', () => {
  const msg = 'I opened a build session. Then it brings you a short plan to approve and asks your go before each commit. It will also show you the final wording.\n\nThe only open item is the Pixel. The build session tracks that.\n\n' + CLOSE_PHRASE + '.';
  assert.equal(classifyStop(stop(msg), [human()]).state, 'done');
});

test('a handoff to a fresh tab is done, even with asks the successor will repeat or mail it inherits', () => {
  for (const msg of [
    'Handed off to a fresh tab, "Build grants". It will ask you the two open questions again.\n/Users/x/handoffs/a.md',
    'I handed off to a fresh tab because this session\'s context got too large. PR #21 is open and waiting on review.\nHandoff file:\n/Users/x/handoffs/b.md',
    'The new tab confirmed it started and takes over.\n1. **Smooth test.** Look relayed your go for it this morning, so you can see it before you pick a fix.\nThe handoff file:\n/Users/x/handoffs/c.md',
    'I started one new session to handle both items. It needs your go before committing.\nThis tab closes when this reply ends.'
  ]) {
    const r = classifyStop(stop(msg), [human(), post({ to: 'ota-side', message: 'READY' })]);
    assert.equal(r.state, 'done', msg);
    assert.equal(r.reason, 'handoff', msg);
  }
});

test('a handoff that is only promised is not done', () => {
  const r = classifyStop(stop('I\'ll hand off to a fresh tab once you answer. Should I keep the worktree?'), [human()]);
  assert.equal(r.state, 'needs-you');
});

test('"decide whether" at the end is an ask', () => {
  const r = classifyStop(stop('Her session should say which account each profile uses. If one is Flarmio, decide whether it should be on her laptop at all.'), [human(), post({ to: 'harness-pc', message: 'x' })]);
  assert.equal(r.state, 'needs-you');
});

test('a peer\'s handoff or a quoted one is not this tab handing off', () => {
  for (const msg of [
    'tire-v2-task15b handed off to a fresh session under the same name, so your answers still reach it.\n2. **Copy the page to the PC?** Rec: yes.',
    'So sessions that ended differently get a warning. Examples: a handoff ("I handed off to a new tab..."). Should I widen it?'
  ]) assert.equal(classifyStop(stop(msg), [human()]).state, 'needs-you', msg);
});

// Wrong "!" marks he reported on 2026-12-23 ("I'm not needed here, why is the
// ! still here"). Real endings, shortened.
const NOT_NEEDED_ENDINGS = [
  // NutriBox e-shop, 10:49 and 08:25
  'I told the coordinator the PRs wait on your go and offered to do them myself if it prefers. No reply yet.\n\nNext, I\'ll fix whatever Lily finds. Neither PR merges until you\'ve tested by hand and said go.\n\nNothing needed from you right now.',
  'You don\'t need to do anything yet. When the suite finishes I\'ll send the result and ask for your go to commit, push and open the PR.',
  // NutriBox portions and coordinator, 10:53 and 10:51
  'Test list: /x/portions.md\n\nI don\'t need anything from you right now. Keep this tab open: the coordinator will send me anything Lily finds, and I\'ll fix it here.',
  'When the PRs are ready, I\'ll combine all the branches.\n\nYou don\'t need to do anything now. Lily\'s reviews and the tabs\' replies come back to me here.',
  'Nothing is needed from you yet.',
];
test('an ending that says nothing is needed from him is waiting, not needs-you', () => {
  for (const msg of NOT_NEEDED_ENDINGS) {
    const r = classifyStop(stop(msg), [human()]);
    assert.equal(`${r.state}/${r.reason}`, 'waiting/said', msg);
  }
});

test('"nothing needed" does not hide a real ask', () => {
  for (const msg of [
    'Should I merge #57 first?\n\nNothing else is needed from you right now.',
    'Reply "rec" for yes to both.\n\nNothing else needed from you right now.',
    '**Still waiting for your go, in this order**\n1. Merge #57.\n2. Install it.\n\nNothing is needed from you right now.',
    'Pushing it needs your go.\n\nNothing else is needed from you.',
    'Still yours to decide:\n1. Merge PR #49, the Mac check?\n2. The slots PR: you pick before it merges. Nothing needed from you yet.\n3. The three changes: I recommend deciding later.',
    'Nothing is needed from you until the build ends, then approve the prompt.',
    'Nothing needed from you except the PC password.',
  ]) assert.equal(classifyStop(stop(msg), [human()]).state, 'needs-you', msg);
});

test('"nothing needed" keeps an earlier unanswered question up', () => {
  const entries = [human(), { type: 'assistant', message: { content: [{ type: 'text', text: 'Should I merge it?' }] } }, peerWake()];
  assert.equal(classifyStop(stop('The peer is done.\n\nNothing needed from you right now.'), entries).state, 'needs-you');
});

test('"I have your go" is not an ask', () => {
  const bg = { background_tasks: [{ description: 'Wait for CI' }] };
  for (const msg of ['I have your go for #61 and will merge it once CI is green.', 'I\'ve got your go for #61.', 'I already have your go for the merge.', 'You gave your go for #61 this morning.']) {
    assert.equal(classifyStop(stop(msg, bg), [human()]).state, 'waiting', msg);
  }
  for (const msg of ['I need your go.', 'I\'m waiting for your go.', 'I have your go for X but need your go for Y.', 'I\'ll merge once I have your go.', 'It stays unmerged until I have your go.', 'I don\'t have your go for the push.']) {
    assert.equal(classifyStop(stop(msg, bg), [human()]).state, 'needs-you', msg);
  }
});

test('a tab that says it is closing now is done', () => {
  for (const msg of ['Closing now.', 'Closing this tab now.', 'This tab closes now. The fix is on main and its Windows job passed.', 'The invoicing task is created, and this session closes now.', 'Closing this tab now. The PC key rotation is done, and the two follow-ups run in their own tabs.']) {
    const r = classifyStop(stop(msg), [human()]);
    assert.equal(`${r.state}/${r.reason}`, 'done/done-phrase', msg);
  }
  for (const msg of [
    'Closing this session. Your go for the pull and copy is still needed in the harness-pc tab.',
    'Closing now needs the PC password first.',
    'This tab closes now, but the push still needs your go.',
    'I\'m closing the old issues now.',
    'Not closing now: the build failed.',
  ]) assert.equal(classifyStop(stop(msg), [human()]).state, 'needs-you', msg);
});
