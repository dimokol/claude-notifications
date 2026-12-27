#!/usr/bin/env node
// hook-user-prompt.js — Claude Code UserPromptSubmit hook.
// Advances the stageId for this session so the next Stop/Notification
// will be treated as a fresh stage and fire a notification even if its
// event type matches the previous one. No OS notification, no sound.
//
// Whatever this prints lands in the model's context, so it prints one thing
// only: when a task or another session wakes up a session whose tab is marked
// for an unanswered question, how to say that the question is settled.
const fs = require('fs');
const path = require('path');
const { getStateDir } = require('./lib/state-paths');
const { advanceOnPrompt } = require('./lib/stage-dedup');
const { readAttentionState, writeAttentionState } = require('./lib/attention-state');
const { logTransition } = require('./lib/attention-log');
const { shouldSkipForHost } = require('./lib/host-optout');
const { asksNow } = require('./lib/stop-classifier');
const { readTurnEntries } = require('./lib/transcript-turn');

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
  const was = fromHim ? null : readAttentionState(sessionId);
  const asks = was && was.declares ? asksNow(was, transcriptPath ? readTurnEntries(transcriptPath, { since: Date.parse(was.updatedAt) }) : []) : null;
  const held = asks ? asks.filter(q => q.holds).map(q => q.text) : [];
  const newest = asks && asks.length > 0 ? asks[asks.length - 1].text : '';
  const res = writeAttentionState(sessionId, {
    ...next,
    openAsk: fromHim ? false : asks ? held.length > 0 : undefined,
    ask: fromHim ? '' : asks ? held[held.length - 1] || newest : undefined,
    asks: fromHim ? [] : asks || undefined,
    cwd,
    configDir: process.env.CLAUDE_CONFIG_DIR || undefined,
    transcriptPath
  }, { now: startedAt });
  if (res.written) {
    logTransition({ sessionId, previous: res.previous, next, event: 'UserPromptSubmit', cwd, transcriptPath, now: startedAt });
  }
  if (held.length > 0) {
    const several = held.length > 1;
    const additionalContext = `This tab is still marked "needs you", because the user hasn't answered: ${held.slice(-5).map(q => `"${q || 'your earlier question'}"`).join(', ')}${held.length > 5 ? ` and ${held.length - 5} older` : ''}. ` +
      'If nothing you asked holds you up any more, write one of these on a line of its own as soon as you know, before you go on with the work, or the mark stays: ' +
      '"Settled: <the question>" (answered somewhere else, or it no longer matters) or "Can wait: <the question>" (still open, but you go on without it). Once is enough.' +
      (several ? ' Either line counts for all of them. If one of them still holds you up, keep the line for the end of your turn, ask that one again there, and end with "Status: needs you".' : '');
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
  }
})();
