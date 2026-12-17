#!/usr/bin/env node
// hook-user-prompt.js — Claude Code UserPromptSubmit hook.
// Advances the stageId for this session so the next Stop/Notification
// will be treated as a fresh stage and fire a notification even if its
// event type matches the previous one. No OS notification, no sound.
const fs = require('fs');
const path = require('path');
const { getStateDir } = require('./lib/state-paths');
const { advanceOnPrompt } = require('./lib/stage-dedup');
const { writeAttentionState } = require('./lib/attention-state');
const { logTransition } = require('./lib/attention-log');
const { shouldSkipForHost } = require('./lib/host-optout');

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
  // Must print nothing: UserPromptSubmit stdout is injected into the model's
  // context.
  const cwd = typeof input.cwd === 'string' ? input.cwd : projectDir;
  const transcriptPath = typeof input.transcript_path === 'string' ? input.transcript_path : undefined;
  const next = { state: 'working', reason: 'prompt' };
  const res = writeAttentionState(sessionId, {
    ...next,
    openAsk: fromHim ? false : undefined,
    cwd,
    configDir: process.env.CLAUDE_CONFIG_DIR || undefined,
    transcriptPath
  }, { now: startedAt });
  if (res.written) {
    logTransition({ sessionId, previous: res.previous, next, event: 'UserPromptSubmit', cwd, transcriptPath, now: startedAt });
  }
})();
