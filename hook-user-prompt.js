#!/usr/bin/env node
// hook-user-prompt.js — Claude Code UserPromptSubmit hook.
// Advances the stageId for this session so the next Stop/Notification
// will be treated as a fresh stage and fire a notification even if its
// event type matches the previous one. No OS notification, no sound.
//
// Whatever this prints lands in the model's context, so it prints two things
// only: when a task or another session wakes up a session whose tab is marked
// for an unanswered question, how to say that the question is settled. And when
// the user answers a question that another tab waits with too, which tab that is.
const fs = require('fs');
const path = require('path');
const { getStateDir } = require('./lib/state-paths');
const { advanceOnPrompt } = require('./lib/stage-dedup');
const { readAttentionState, writeAttentionState } = require('./lib/attention-state');
const { logTransition, logSameQuestion, sessionTitle } = require('./lib/attention-log');
const { shouldSkipForHost } = require('./lib/host-optout');
const { asksNow } = require('./lib/stop-classifier');
const { readTurnEntries } = require('./lib/transcript-turn');
const { sameQuestionElsewhere, sharedNote } = require('./lib/same-question');
const { chatNameOf } = require('./lib/peer-status');
const { isComplaint, saveCase } = require('./lib/mark-case');

(() => {
  // A host that opts out of our notifications gets no stage bookkeeping
  // either: nothing reads it, and the writes would churn the state dir.
  if (shouldSkipForHost(process.env)) process.exit(0);

  const startedAt = Date.now();
  let sessionId = '';
  let input = {};
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8')) || {};
    sessionId = typeof input.session_id === 'string' ? input.session_id : '';
  } catch (_) {
    process.exit(0);
  }
  if (!sessionId) process.exit(0);

  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  let workspaceRoot = projectDir;
  let searchDir = projectDir;
  while (searchDir !== path.dirname(searchDir)) {
    if (searchDir === homeDir) break;
    if (fs.existsSync(path.join(searchDir, '.vscode'))) {
      workspaceRoot = searchDir;
    }
    searchDir = path.dirname(searchDir);
  }

  // Ensure state dir exists before any write.
  fs.mkdirSync(getStateDir(workspaceRoot), { recursive: true });
  advanceOnPrompt(workspaceRoot, sessionId);

  // A peer's or task's wake-up is not him: his open question stays open.
  const fromHim = !/^\s*(AGENT CHAT INBOX NOTIFICATION|Another Claude session sent a message|<(task-notification|cross-session-message|system-reminder)\b)/.test(typeof input.prompt === 'string' ? input.prompt : '');

  // He acted: the tab's mark clears. Pids carry over from the last Stop or
  // permission event (this hook is synchronous, so no process walk here).
  const cwd = typeof input.cwd === 'string' ? input.cwd : projectDir;
  const transcriptPath = typeof input.transcript_path === 'string' ? input.transcript_path : undefined;
  const next = { state: 'working', reason: 'prompt' };
  // Only for sessions that write status lines: nothing else reads the answer.
  // It may have asked or said so since the file was written: earlier in this turn,
  // or in a reply whose Stop hook is still running.
  const was = readAttentionState(sessionId);
  const asks = !fromHim && was && was.declares ? asksNow(was, transcriptPath ? readTurnEntries(transcriptPath, { since: Date.parse(was.updatedAt) }) : []) : null;
  const open = (asks || []).map(q => q.text);
  // Told once per question: of 479 reminders in two days 276 had nothing new (2026-12-30).
  const told = (was && was.told) || [];
  const remind = open.some(q => !told.includes(q));
  const res = writeAttentionState(sessionId, {
    ...next,
    openAsk: fromHim ? false : asks ? open.length > 0 : undefined,
    ask: fromHim ? '' : asks ? open[open.length - 1] || '' : undefined,
    asks: fromHim ? [] : asks || undefined,
    told: fromHim ? [] : asks ? open : undefined,
    // What runs now is older than this prompt (lib/stop-classifier.js).
    shells: fromHim && was && Array.isArray(was.shells) ? was.shells.map(s => ({ ...s, old: true })) : undefined,
    cwd,
    configDir: process.env.CLAUDE_CONFIG_DIR || undefined,
    transcriptPath
  }, { now: startedAt });
  if (res.written) {
    logTransition({ sessionId, previous: res.previous, next, event: 'UserPromptSubmit', him: fromHim, cwd, transcriptPath, now: startedAt });
  }
  // A wrong mark he complains about is kept as a test for the next version.
  const complains = fromHim && was && was.declares && isComplaint(input.prompt);
  if (complains) {
    try { saveCase({ sessionId, said: input.prompt, was, title: sessionTitle(transcriptPath), cwd, transcriptPath, now: startedAt }); } catch (_) {}
  }
  const tell = (additionalContext) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
  // A complaint answers nothing, so there is nothing to pass on to another tab.
  const found = fromHim && !complains ? sameQuestionElsewhere(sessionId, was) : null;
  if (found) {
    logSameQuestion({ sessionId, transcriptPath, cwd, found, now: startedAt });
    tell(sharedNote(found, chatNameOf(found.id)));
  }
  if (remind) {
    const additionalContext = `This tab is marked "needs you", because the user hasn't answered: ${open.slice(-5).map(q => `"${q || 'your earlier question'}"`).join(', ')}${open.length > 5 ? ` and ${open.length - 5} older` : ''}. ` +
      'The mark stays until they do, also while you go on without the answer. If it was answered somewhere else, was put off for later, or no longer matters, write "Settled: <the question>" ' +
      'on a line of its own as soon as you know, before you go on with the work. Once is enough.' +
      (open.length > 1 ? ' The line counts for all of them. If one of them is still open, keep the line for the end of your turn, ask that one again there, and end with "Status: needs you: <what>".' : '');
    tell(additionalContext);
  }
})();
