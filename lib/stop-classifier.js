// lib/stop-classifier.js — decide what a finished main-session turn means for
// the user: needs-you, waiting, or done. Pure: Stop payload + the entries of
// the turn (from lib/transcript-turn.js) in, { state, reason, detail } out.
//
// The session says it itself, in the last line of its reply
// (lib/declared-status.js). A wrong quiet mark hides a blocked session and a
// wrong needs-you costs one glance, so every doubt ends in needs-you:
//   1. "needs you" -> needs-you/stop, openAsk.
//   2. An earlier stop left a question with him that he hasn't replied to -> the
//      same. A peer's or a task's wake-up doesn't answer him. Two things end it:
//      the session says so ("Settled:", also while it still works), or a fresh
//      session confirmed it took the work over, and asks him again.
//   3. "waiting on X" or "done" under a question to him -> needs-you/raised. Talk
//      of what waits for him elsewhere doesn't count. From 27 to 28 December a
//      question above "waiting on" gave no mark, because the session goes on
//      without the answer. Then a tab with five questions had no mark, and he
//      wants one sign whenever something waits for him.
//   4. No status line -> needs-you/undeclared. Sessions that never wrote one
//      (other users, tabs older than the rule) keep the two waits that need no
//      wording: a running background task and unanswered agent-chat mail. A
//      question near the end beats both, and a shell from before his last prompt
//      isn't a wait: a dev server runs for hours, and every turn next to it was
//      silent (2026-12-30).
//   5. "waiting on X" -> waiting, reason background, peer or said by what can
//      wake it. "said" has nothing that can, so hook.js gives it a time limit,
//      unless it waits for his answer in another tab (elsewhere).
//   6. "done" -> done/declared, or waiting while a background task still runs.
//      hook.js then checks the claim (lib/close-check.js).
// The wording rules this replaced are in git history, last at 2067fd9.

const { parseStatus, leftForHim, askedHere, askedNearEnd, questionPart, ASKS, ASKED_ELSEWHERE } = require('./declared-status');
const { questionsIn } = require('./same-question');

const MAX_DETAIL = 120;
const MAX_ASKS = 20;
const AGENT_CHAT_POST = 'mcp__agent-chat__post';
const AGENT_CHAT_INBOX = 'mcp__agent-chat__inbox';

function cap(s) {
  const t = String(s || '').trim().replace(/\s+/g, ' ');
  return t.length > MAX_DETAIL ? t.slice(0, MAX_DETAIL - 1) + '…' : t;
}

function firstLine(s) {
  if (typeof s !== 'string') return '';
  const line = s.split('\n').find(l => l.trim() !== '');
  return cap(line || '');
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(b => (b && typeof b.text === 'string') ? b.text : '').join(' ');
}

function isStop(e) {
  return !!e && e.type === 'system' && e.subtype === 'stop_hook_summary';
}

/** Index of his last reply: a prompt, or an answered AskUserQuestion. -1 when
 *  it is further back than what was read of the transcript. */
function lastReply(entries) {
  const asked = new Set();
  let at = -1;
  entries.forEach((e, i) => {
    if (entryOrigin(e) === 'human') { at = i; return; }
    if (!e || e.isSidechain) return;
    const content = e.message && e.message.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (!b) continue;
      if (e.type === 'assistant' && b.type === 'tool_use' && b.name === 'AskUserQuestion') asked.add(b.id);
      if (e.type === 'user' && b.type === 'tool_result' && asked.has(b.tool_use_id) && !b.is_error) at = i;
    }
  });
  return at;
}

/** The text of a main-session assistant entry, or ''. */
function assistantText(e) {
  if (!e || e.type !== 'assistant' || e.isSidechain || !e.message) return '';
  const content = e.message.content;
  const t = typeof content === 'string' ? content : textOf(Array.isArray(content) ? content.filter(b => b && b.type === 'text') : []);
  return t.trim() ? t : '';
}

/** What the session wrote since his last prompt, as { text, written, at, midTurn }.
 *  The last text before every peer or task wake-up is that turn's reply, and `at` is
 *  when it ended. The ones before it are midTurn: narration, where only a "Settled"
 *  line counts. */
function textsSoFar(entries) {
  const start = Math.max(0, lastReply(entries));
  // Real stops leave a summary entry. A wake-up can also land mid-turn, so it
  // only marks a stop in transcripts without those entries.
  const marked = entries.some(isStop);
  const out = [];
  let last = null;
  const flush = (more) => { if (last) out.push({ ...last, ...more }); last = null; };
  for (let i = start; i < entries.length; i++) {
    const e = entries[i];
    const origin = entryOrigin(e);
    if (marked ? isStop(e) : (origin && origin !== 'human')) {
      flush({ at: Date.parse(e.timestamp), midTurn: false });
      continue;
    }
    const text = assistantText(e);
    if (!text) continue;
    flush();
    const written = Date.parse(e.timestamp);
    last = { text, written, at: written, midTurn: true };
  }
  flush();
  return out;
}

/**
 * Who started this entry: 'human' | 'peer' | 'task-notification' | other kind
 * string, or null when the entry isn't a turn trigger (assistant output, tool
 * results, skill bodies, compaction summaries). Current Claude Code tags user
 * entries and queued commands with origin.kind; untagged entries fall back to
 * "plain, non-meta text is a human prompt".
 */
function entryOrigin(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.type === 'attachment') {
    const a = entry.attachment;
    if (!a || a.type !== 'queued_command') return null;
    return (a.origin && typeof a.origin.kind === 'string') ? a.origin.kind : null;
  }
  if (entry.type !== 'user' || entry.isSidechain) return null;
  const content = entry.message && entry.message.content;
  if (Array.isArray(content) && content.some(b => b && b.type === 'tool_result')) return null;
  if (entry.origin && typeof entry.origin.kind === 'string') return entry.origin.kind;
  if (entry.isMeta || entry.isCompactSummary) return null;
  const text = textOf(content).trim();
  if (!text || text.startsWith('<')) return null;
  return 'human';
}

function resultText(b) {
  return typeof b.content === 'string' ? b.content : textOf(b.content);
}

/**
 * Direct mail this session sent that nobody answered yet: [{ id, to }], oldest
 * first. `carried` is the list its previous Stop saved, so mail older than his
 * last prompt still counts. Replaying the same turn twice gives the same list.
 * A send that failed never got out, and fyi mail expects no answer. A wake-up
 * whose inbox can't be read clears everything: a wrong wait hides a session.
 */
function pendingMail(entries, carried = []) {
  let open = carried.filter(m => m && typeof m.to === 'string' && m.to);
  const inboxCalls = new Set();
  let unread = false; // woken by agent-chat, its inbox not seen yet
  for (const e of entries) {
    if (!e || e.isSidechain) continue;
    if (entryOrigin(e) === 'peer') {
      const name = e.origin && e.origin.name;
      if (name) open = open.filter(m => !sameName(m.to, name));
      else unread = true;
    }
    const content = e.message && e.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b) continue;
      if (e.type === 'assistant' && b.type === 'tool_use') {
        const input = b.input || {};
        if (b.name === AGENT_CHAT_INBOX) inboxCalls.add(b.id);
        if (b.name === AGENT_CHAT_POST && typeof input.to === 'string' && input.to && input.fyi !== true) {
          if (unread) { open = []; unread = false; }
          open = [...open.filter(m => m.id !== b.id), { id: b.id, to: input.to }];
        }
      } else if (e.type === 'user' && b.type === 'tool_result') {
        if (b.is_error) { open = open.filter(m => m.id !== b.tool_use_id); continue; }
        const text = resultText(b);
        const sent = open.find(m => m.id === b.tool_use_id);
        if (sent) {
          const id = /"message_id"\s*:\s*"([^"]+)"/.exec(text);
          if (id) sent.message = id[1];
        } else if (inboxCalls.has(b.tool_use_id)) {
          let mail;
          try { mail = JSON.parse(text); } catch (_) { mail = null; }
          if (!Array.isArray(mail)) continue;
          unread = false;
          for (const got of mail) {
            if (!got) continue;
            open = open.filter(m => !sameName(m.to, got.from) && !(m.message && m.message === got.reply_to));
          }
        }
      }
    }
  }
  return unread ? [] : open;
}

function sameName(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

/** The text of a question as the state file keeps it. */
function shown(line) {
  return cap(questionPart(line, MAX_DETAIL));
}

/** What a reply leaves with him, or '': what its status line says, else its question. */
function askIn(reply) {
  return reply.status === 'needs-you' ? reply.what || askOf(reply.body) : askedHere(reply);
}

/** An open question as the state file keeps it. holds: a window that still runs 3.12 takes the mark off without it.
 *  parts: every question of that reply in full, to compare with other tabs (lib/same-question.js). */
function question(text, parts) {
  return { text, holds: true, ...(Array.isArray(parts) && parts.length > 0 && { parts }) };
}

/** The open questions in a state file, oldest first. Before 3.12 it had one, without a list. */
function savedAsks(s) {
  if (!s) return [];
  if (Array.isArray(s.asks)) return s.asks.filter(q => q && typeof q.text === 'string').map(q => question(q.text, q.parts));
  return s.openAsk || s.ask ? [question(s.ask || s.detail || '')] : [];
}

/**
 * The open questions after one more reply. "Settled" closes all of them, not
 * only the one it names: a session asks the same thing again in other words, and
 * those can't be told apart from a second question. The reminder in
 * hook-user-prompt.js names them all. "Can wait" names one that is still open.
 * midTurn: the text isn't a reply, so it leaves no question with him.
 */
function afterReply(asks, reply, left, midTurn = false) {
  let open = reply.settled ? [] : asks;
  if (reply.canWait && open.length === 0 && !(midTurn && asks.length === 0)) open = [question(shown(reply.canWait))];
  if (!left) return open;
  const text = shown(left);
  return [...open.filter(q => q.text !== text), question(text, reply.status === 'needs-you' ? questionsIn(reply.body) : [])];
}

/**
 * The questions earlier stops left with him. An earlier reply without a status
 * line counts if its own stop was marked open (openAsk). A session that learned
 * the rule halfway has older ones that weren't.
 *
 * What the previous stop saved counts too when his last reply is out of reach:
 * transcript-turn.js reads 8 MB, a busy session writes more. Replaying a reply
 * the saved list already knows changes nothing.
 */
function carriedAsks(msg, entries, { openAsk, declares, handedOff = 0, ...saved }) {
  const outOfReach = lastReply(entries) < 0 && !(entries.length > 0 && handedOff > Date.parse(entries[0].timestamp));
  let asks = outOfReach ? savedAsks({ openAsk, ...saved }) : [];
  for (const { text, at, midTurn } of textsSoFar(entries)) {
    if (text === msg) continue; // this stop's own summary, already written
    if (handedOff > at) continue; // the fresh session asks it again
    const reply = parseStatus(text, declares);
    const left = midTurn ? '' : !reply.status && openAsk ? askOf(reply.body) : askIn(reply);
    asks = afterReply(asks, reply, left, midTurn);
  }
  return asks;
}

/**
 * The saved questions of a session that writes status lines, with what it wrote
 * after the file: while still at work, or in a reply whose Stop hook isn't
 * through. That hook runs async, and its write is dropped when a wake-up's hook
 * writes first, so a question in such a reply counts here (2026-12-27).
 */
function asksNow(state, entries) {
  let asks = savedAsks(state);
  for (const { text, written, midTurn } of textsSoFar(entries)) {
    if (!(written >= Date.parse(state.updatedAt))) continue; // counting a text twice changes nothing
    const reply = parseStatus(text, true);
    const working = midTurn && !reply.status;
    asks = afterReply(asks, reply, working ? '' : reply.status ? askIn(reply) : askOf(reply.body), working);
  }
  return asks;
}

/** What to show for a reply that needs him: its question, else his errand, else its first line. */
function askOf(body) {
  return leftForHim(body, true) || body.split('\n').reverse().find(l => ASKS.test(l)) || leftForHim(body) || firstLine(body) || 'needs you';
}

/**
 * The shells still running at this stop, as { id, old }. old: since before his last
 * prompt, which hook-user-prompt.js sets. before: the list the previous stop saved. After
 * a turn he interrupted there was no stop, so its shells count as new for one more turn.
 */
function runningShells(payload, before) {
  const was = Array.isArray(before) ? before : [];
  const tasks = payload && Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
  return tasks.filter(t => t && t.type === 'shell' && t.id).map(({ id }) => ({ id, old: was.some(s => s && s.id === id && s.old) }));
}

/**
 * @param {object} payload Stop hook stdin
 * @param {object[]} entries transcript entries of the turn (may be empty)
 * @param {{mail?: object[], declares?: boolean, openAsk?: boolean, asks?: object[], handedOff?: number, shells?: object[]}} [opts]
 *   mail: what pendingMail returned. declares: this session wrote a status line
 *   before. openAsk: the previous stop was left open and he hasn't replied.
 *   asks: the questions it left with him (savedAsks).
 *   handedOff: when a fresh session confirmed it took over, in ms.
 *   shells: what runningShells returned.
 * @returns {object} quiet: it needs him for an older question only, and its own work
 *   goes on. Without status lines, so nothing else says that this turn is no news.
 */
function classifyStop(payload, entries, opts = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const msg = typeof p.last_assistant_message === 'string' ? p.last_assistant_message : '';
  const turn = Array.isArray(entries) ? entries.filter(e => e && typeof e === 'object') : [];
  const reply = parseStatus(msg, opts.declares);
  const { status, what, body } = reply;
  const declares = !!(opts.declares || status);
  const result = (state, reason, detail, more) => ({ state, reason, detail: cap(detail), ...(declares && { declares }), ...more });

  const old = new Set(declares ? [] : (opts.shells || []).filter(s => s.old).map(s => s.id));
  const tasks = (Array.isArray(p.background_tasks) ? p.background_tasks : []).filter(t => !(t && old.has(t.id)));
  const crons = Array.isArray(p.session_crons) ? p.session_crons : [];
  const mail = opts.mail || pendingMail(turn);

  const before = carriedAsks(msg, turn, { ...opts, declares });
  const own = askIn(reply) || (declares ? '' : askedNearEnd(body));
  const asks = afterReply(before, reply, own);
  const quiet = !declares && !own && tasks.length + crons.length + mail.length > 0;
  const needsHim = (reason, text, open) => result('needs-you', reason, text, { openAsk: true, ask: text, asks: open.slice(-MAX_ASKS), ...(quiet && { quiet }) });
  if (asks.length > 0) {
    const { text } = asks[asks.length - 1];
    const older = reply.settled ? [] : before;
    const overruled = status !== 'needs-you' && status && !older.some(q => q.text === text);
    return needsHim(overruled ? 'raised' : status || older.length > 0 ? 'stop' : 'undeclared', text, asks);
  }
  if (!status && declares) return needsHim('undeclared', firstLine(body), [question(firstLine(body))]);
  const waiting = (reason, detail, more) => result('waiting', reason, detail, more);

  if (tasks.length > 0 || crons.length > 0) {
    const first = tasks.find(t => t && t.description) || crons.find(c => c && (c.prompt || c.description));
    return waiting('background', what || (first ? first.description || first.prompt : ''));
  }
  if (status === 'done') return result('done', 'declared', firstLine(body));
  if (mail.length > 0) return waiting('peer', what || `reply from ${mail[mail.length - 1].to}`);
  if (status === 'waiting') return waiting('said', what, ASKED_ELSEWHERE.test(what) && { elsewhere: true });
  return result('needs-you', 'undeclared', firstLine(body));
}

module.exports = { classifyStop, runningShells, savedAsks, asksNow, pendingMail, entryOrigin, assistantText, MAX_DETAIL };
