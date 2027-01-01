// lib/mark-case.js — the user complains about a tab mark ("why is there a needs you
// here?"), and the prompt hook saves the case: his words, the mark, the reply it came
// from, and the marks of the other open tabs. Only for sessions that write status lines.
//
// Why (2026-12-30): from 6 to 28 December he reported a wrong mark 26 times, and each
// time a session had to find the reply again. The fixes were tested on whatever that
// session remembered.
//
// A saved case is a test for the next version: scripts/replay-attention.js --cases.
// `want` says which mark was right. It's null until somebody has judged the case.
//
// The files stay on this machine. No tool output is kept, only what the session and the
// user wrote. Nothing is printed, so it costs no tokens.

const fs = require('fs');
const path = require('path');
const { getAttentionDir, readAttentionState } = require('./attention-state');
const { classifyStop, assistantText, entryOrigin } = require('./stop-classifier');
const { readTurnEntries } = require('./transcript-turn');
const { openSessions } = require('./peer-status');
const { handedOffAt } = require('./handoff');

// What he calls a mark, close to a word that questions it. In 1,779 messages of six weeks
// this found all 28 complaints and 2 others. A false hit costs one small file.
const NAMED = /["'\u201c\u2018]?\bneeds? (you|me)\b|\b(the|an?|have|had|this|leave|left|shows?) ["']?(!|x|\u26a0)["']?(?= |\?|$)|(^|\s)["']?(!|x|\u26a0)["']? (icon|mark|sign)\b|\b(tab|needs[- ]you) (icon|mark|sign|alert)\b|\bwrong mark\b|\btab (is )?(both |still )?done\b/gi;
const DOUBTED = /\bwhy\b|\bstill\b|\bwrong(ly)?\b|\bshould(n.?t| not)\b|\bagain\b|\bmarked\b|\binstead\b|\bsays\b|\bmiss\b|\bfix (this|it)\b|\bdid we\b/gi;
const NEAR = 120; // characters
const MAX_SAID = 2500; // a longer message is a brief, and a complaint only when it starts with one
const START = 200; // 2027-01-01: "why is there here a needs you?" above 3,600 characters about other work

// The reasons classifyStop gives. Every other mark depends on something outside the
// reply: git, open PRs, agent-chat, or two hours without an answer.
const FROM_REPLY = new Set(['stop', 'raised', 'undeclared', 'declared', 'background', 'peer', 'said']);

function getCasesDir() {
  return path.join(getAttentionDir(), 'cases');
}

function isComplaint(text) {
  if (typeof text !== 'string') return false;
  if (text.length > MAX_SAID) return isComplaint(text.slice(0, START));
  const doubts = [...text.matchAll(DOUBTED)].map(m => m.index);
  return [...text.matchAll(NAMED)].some(m => doubts.some(at => Math.abs(at - m.index) <= NEAR));
}

/** The entries with only what classifyStop reads. */
function slim(entries) {
  const asked = new Set();
  const block = (b) => {
    if (!b) return null;
    if (b.type === 'text') return { type: 'text', text: b.text };
    if (b.type === 'tool_use' && b.name === 'AskUserQuestion') { asked.add(b.id); return { type: b.type, id: b.id, name: b.name }; }
    if (b.type === 'tool_result') return { type: b.type, tool_use_id: asked.has(b.tool_use_id) ? b.tool_use_id : '', is_error: b.is_error };
    return null;
  };
  return entries.filter(e => e && !e.isSidechain && ['assistant', 'user', 'system', 'attachment'].includes(e.type)).map(e => {
    const { type, subtype, timestamp, isMeta, isCompactSummary, origin, attachment, message } = e;
    const content = message && message.content;
    return { type, subtype, timestamp, isMeta, isCompactSummary, origin,
      attachment: attachment && { type: attachment.type, origin: attachment.origin },
      message: message && { content: Array.isArray(content) ? content.map(block).filter(Boolean) : content } };
  }).filter(e => entryOrigin(e) || (e.type === 'system' && e.subtype === 'stop_hook_summary') || (e.message && e.message.content && e.message.content.length > 0));
}

/** The marks of the other open tabs: he may be looking at one of them. */
function otherTabs(sessionId, sessions) {
  return sessions().filter(s => s.id && s.id !== sessionId).map(({ id, name }) => {
    const s = readAttentionState(id);
    return s && { id, title: name || '', state: s.state, reason: s.reason, detail: s.detail };
  }).filter(Boolean);
}

/** Saves the case. was: the session's state from before his message. */
function saveCase({ sessionId, said, was, title, cwd, transcriptPath, now = Date.now() }, sessions = openSessions) {
  const entries = slim(transcriptPath ? readTurnEntries(transcriptPath, { answered: true }) : []);
  const reply = entries.map(assistantText).filter(Boolean).pop() || '';
  const ts = new Date(now).toISOString();
  const file = path.join(getCasesDir(), `${ts.replace(/[:.]/g, '-')}-${sessionId.slice(0, 8)}.json`);
  fs.mkdirSync(getCasesDir(), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, ts, sessionId, title, project: cwd || '', said, want: null, mark: was, reply,
    handedOff: handedOffAt(sessionId), tabs: otherTabs(sessionId, sessions), entries }, null, 1), { mode: 0o600 });
  return file;
}

/** The saved cases, oldest first, each with its file. */
function readCases(dir = getCasesDir()) {
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort(); } catch (_) {}
  return names.map(n => {
    try { return { ...JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')), file: path.join(dir, n) }; } catch (_) { return null; }
  }).filter(Boolean);
}

/**
 * What this version makes of the reply in a saved case.
 * @returns {{now: string|null, result: 'right'|'wrong'|'open'|'by hand'}} now: the mark it
 *   would give. open: nobody has said yet which mark is right.
 */
function replayCase({ mark, reply, entries, handedOff, want }) {
  if (!mark || !FROM_REPLY.has(mark.reason)) return { now: null, result: 'by hand' };
  // The payload isn't kept. A task counts for the mark only when it says so.
  const tasks = mark.reason === 'background' ? [{ description: mark.detail }] : [];
  const { state } = classifyStop({ last_assistant_message: reply, background_tasks: tasks, session_crons: [] }, entries,
    { mail: mark.mail || [], shells: mark.shells, declares: !!mark.declares, openAsk: !!mark.openAsk, asks: mark.asks, handedOff });
  return { now: state, result: !want ? 'open' : state === want ? 'right' : 'wrong' };
}

module.exports = { getCasesDir, isComplaint, saveCase, readCases, replayCase, slim };
