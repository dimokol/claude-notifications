// lib/stop-classifier.js — decide what a finished main-session turn means for
// the user: needs-you, waiting, or done. Pure: Stop payload + the entries of
// the turn (from lib/transcript-turn.js) in, { state, reason, detail } out.
//
// The session says it itself, in the last line of its reply
// (lib/declared-status.js). A wrong quiet mark hides a blocked session and a
// wrong needs-you costs one glance, so every doubt ends in needs-you:
//   1. "needs you" -> needs-you/stop, openAsk.
//   2. It said "needs you" in an earlier stop he hasn't replied to -> the same.
//      A peer's or a task's wake-up doesn't answer him.
//   3. A quiet status under a question to him -> needs-you/raised. Talk of what
//      waits for him elsewhere doesn't count.
//   4. No status line -> needs-you/undeclared. Sessions that never wrote one
//      (other users, tabs older than the rule) keep the two waits that need no
//      wording: a running background task and unanswered agent-chat mail.
//   5. "waiting on X" -> waiting, reason background, peer or said by what can
//      wake it. "said" has nothing that can, so hook.js gives it a time limit.
//   6. "done" -> done/declared, or waiting while a background task still runs.
//      hook.js then checks the claim (lib/close-check.js).
// The wording rules this replaced are in git history, last at 2067fd9.

const { parseStatus, leftForHim, questionPart, ASKS } = require('./declared-status');

const MAX_DETAIL = 120;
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

/** Index of his last reply: a prompt, or an answered AskUserQuestion. */
function lastReply(entries) {
  const asked = new Set();
  let at = 0;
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

/** The text of each earlier Stop since his last prompt: the last assistant
 *  text before every peer or task wake-up. Mid-turn narration doesn't count. */
function earlierStops(entries) {
  const start = lastReply(entries);
  // Real stops leave a summary entry. A wake-up can also land mid-turn, so it
  // only marks a stop in transcripts without those entries.
  const marked = entries.some(isStop);
  const out = [];
  let last = '';
  for (let i = start; i < entries.length; i++) {
    const e = entries[i];
    const origin = entryOrigin(e);
    if (marked ? isStop(e) : (origin && origin !== 'human')) {
      if (last) out.push(last);
      last = '';
    } else if (e.type === 'assistant' && !e.isSidechain && e.message) {
      const content = e.message.content;
      const blocks = Array.isArray(content) ? content.filter(b => b && b.type === 'text') : [];
      const t = typeof content === 'string' ? content : textOf(blocks);
      if (t.trim()) last = t;
    }
  }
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

/** The question an earlier stop left with him, or ''. An earlier
 *  reply without a line counts if its own stop was marked open (openAsk). A
 *  session that learned the rule halfway has older ones that weren't. */
function carriedAsk(msg, entries, openAsk) {
  for (const prev of earlierStops(entries)) {
    if (prev === msg) continue; // this stop's own summary, already written
    const { status, body } = parseStatus(prev);
    if (status === 'needs-you' || (!status && openAsk)) return askOf(body);
    const left = leftForHim(body, !!status);
    if (left) return left;
  }
  return '';
}

/** What to show for a reply that needs him: its question, else his errand, else its first line. */
function askOf(body) {
  return leftForHim(body, true) || body.split('\n').reverse().find(l => ASKS.test(l)) || leftForHim(body) || firstLine(body) || 'needs you';
}

/**
 * @param {object} payload Stop hook stdin
 * @param {object[]} entries transcript entries of the turn (may be empty)
 * @param {{mail?: object[], declares?: boolean, openAsk?: boolean}} [opts] mail:
 *   what pendingMail returned. declares: this session wrote a status line
 *   before. openAsk: the previous stop was left open and he hasn't replied.
 */
function classifyStop(payload, entries, opts = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const msg = typeof p.last_assistant_message === 'string' ? p.last_assistant_message : '';
  const turn = Array.isArray(entries) ? entries.filter(e => e && typeof e === 'object') : [];
  const { status, what, body } = parseStatus(msg);
  const declares = !!(opts.declares || status);
  const result = (state, reason, detail, more) => ({ state, reason, detail: cap(detail), ...(declares && { declares }), ...more });

  const needsHim = (reason, line) => result('needs-you', reason, questionPart(line, MAX_DETAIL), { openAsk: true });

  if (status === 'needs-you') return needsHim('stop', askOf(body));
  const carried = carriedAsk(msg, turn, !!opts.openAsk);
  if (carried) return needsHim('stop', carried);
  const left = leftForHim(body, !!status);
  if (left) return needsHim(status ? 'raised' : 'undeclared', left);
  if (!status && declares) return needsHim('undeclared', firstLine(body));

  const tasks = Array.isArray(p.background_tasks) ? p.background_tasks : [];
  const crons = Array.isArray(p.session_crons) ? p.session_crons : [];
  if (tasks.length > 0 || crons.length > 0) {
    const first = tasks.find(t => t && t.description) || crons.find(c => c && (c.prompt || c.description));
    return result('waiting', 'background', what || (first ? first.description || first.prompt : ''));
  }
  if (status === 'done') return result('done', 'declared', firstLine(body));
  const mail = opts.mail || pendingMail(turn);
  if (mail.length > 0) return result('waiting', 'peer', what || `reply from ${mail[mail.length - 1].to}`);
  if (status === 'waiting') return result('waiting', 'said', what);
  return result('needs-you', 'undeclared', firstLine(body));
}

module.exports = { classifyStop, pendingMail, entryOrigin, MAX_DETAIL };
