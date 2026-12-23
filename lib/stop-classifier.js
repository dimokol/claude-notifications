// lib/stop-classifier.js — decide what a finished main-session turn means for
// the user: needs-you, waiting, or done. Pure: Stop payload + the entries of
// the turn (from lib/transcript-turn.js) in, { state, reason, detail } out.
//
// Rules, first match wins (reworked 2026-12-09: he wants the mark to mean
// "blocked on me", "waiting on something else" or "nothing left"):
//   H. It says it handed off to a fresh tab, or closes itself this turn ->
//      done/handoff. The successor owns what's left; hook.js skips the
//      close check for it.
//   0. The end of last_assistant_message asks him something -> needs-you/stop,
//      openAsk. A question beats any wait: otherwise it stays hidden until
//      the wait ends, or forever if a peer never answers.
//   1. An earlier stop since his last reply asked something -> needs-you/stop,
//      openAsk. A peer's or a task's wake-up doesn't answer his question, and
//      up to 168 stops in two weeks went quiet on one.
//   2. background_tasks or session_crons non-empty -> waiting/background.
//   3. Agent-chat mail it sent is unanswered (unless it offers to close
//      with nothing open: that's rule 4 early), however old -> waiting/peer.
//   4. Close phrase or done phrase with nothing open in the text ->
//      done/close-phrase or done/done-phrase. hook.js then checks the claim
//      against git, GitHub and worktrees (lib/close-check.js).
//   5. The end says it waits on something that isn't him ("waiting for CI",
//      "I'll report when the build finishes"), or that nothing is needed
//      from him -> waiting/said.
//   6. Otherwise needs-you/stop. A wrong quiet mark hides a blocked session,
//      a wrong needs-you costs one glance.

const CLOSE_PHRASE = "Reply ok and I'll close this session";
const MAX_DETAIL = 120;
const AGENT_CHAT_POST = 'mcp__agent-chat__post';
const AGENT_CHAT_INBOX = 'mcp__agent-chat__inbox';
// Only the end of the message counts: his working agreement puts questions
// last, and an early "why did it fail?" is narration, not an ask.
const ASK_TAIL_CHARS = 600;
const QUESTION_LINE = /\?[\s*_)"'`\u201d]*$/;
// His question format (grilling skill) puts a recommendation after the "?":
// "Ship it? I recommend yes." / "(Recommended: A)" / "Rec: A".
const QUESTION_THEN_REC = /\?[\s*_)"'`\u201d]*[(\-:]*\s*[*_]*\s*(i'?d? (recommend|suggest|lean)|recommend(ed|ation)?\b|rec\b|my (pick|vote|rec)\b|\u27a1)/;
const ASK_PHRASE_RAW = /\byour (go|call|pick|answer|answers|decision|input|review)\b|\bneeds? your\b|\bwaiting (on|for) you\b|\b(questions?|decisions?) for you\b|\bopen questions?\b|\b(q\d+|questions?)\b[^.]*\bstill open\b/i;
// Explicit instructions to him. They must beat a wait (rules 2, 3, 5).
const ASK_INSTRUCTION = /\bdecide (whether|which|if)\b|\b(tell|ping|message) me (when|once|whether|which|["'“*])|\breply (with )?([*_]*["'“](?!ok\b)|\d)|^(?:[-*\d.)\s]*)(say|answer) [*_]*["'“]|\bwait(s|ing)? on you\b|\bneeds? you to\b/i;
// A question to him with something after it on the line: "Should I merge, or
// wait? I'd wait." Plain narration ("Why did it fail? The cache.") isn't one.
const ASK_SENTENCE = /\b(should (i|we)|shall (i|we)|do you|did you|are you|have you|want me|can (i|you)|could (i|you)|would you|may i)\b[^.?!]*\?/i;
// His "your go" in the past, or as a limit, isn't an ask: "merged on your go".
const NOT_ASK = /\b(merged|pushed|committed|released|closed|cleared|installed|posted|sent|deleted|removed|shipped|deployed|done|started)\b[^.?!;]*?\b(on|with|after) your (go|ok|call|answers?)\b|\b(nothing|never|not|won't|don't|isn't|no)\b[^.?!;]*\bwithout your (go|ok)\b|\bclosing needs your ok\b|(?<!\b(?:once|until|till|when|if|after|before|unless|as soon as) )\b(i|we)('ve got| already have| have| got) your (go|ok)\b|\byou gave (me )?your (go|ok)\b/gi;
// Another session's future ask, described by this one: "PCDesk will then ask
// for your go", "Then it brings you a plan and asks your go". Not this tab's.
const THIRD_PARTY_ASK = /\b(?!(?:i|we)\b)[a-z][\w-]*('ll| will)( then| also| still)? (ask|need|bring|show|want)s?\b[^.?!]*|\bthen (?!(?:i|we)\b)[a-z][\w-]* (asks|brings|shows|needs|wants)\b[^.?!]*/gi;
const ASK_PHRASE = { test: (line) => { const past = line.replace(NOT_ASK, '').replace(THIRD_PARTY_ASK, ''); const t = HELD_FOR_HIM.test(past) ? past : past.replace(ON_YOUR, ''); return ASK_PHRASE_RAW.test(t) || ASK_INSTRUCTION.test(t) || ASK_SENTENCE.test(t); } };
const ON_YOUR = /\bon your (pick|go|call|ok|word)\b/gi;
const HELD_FOR_HIM = /\b(wait|hold|block|depend|need|pending|only|until)/i;
// Rule 5. Matched per sentence of the last 3 lines.
const WAIT_SAID = /\b(still |only |just |now )*waiting (on|for|until)\b|\bwaits? (on|for|until)\b|\bthe wait is (on|for)\b|\b(i'll|i will) (report|continue|pick (it |this )?up|merge|come back|check (again|back)|carry on|keep (waiting|watching)|write|send|bring|pass|retry|follow up|update|start)\b[^.?!]*\b(when|once|as soon as|after)\b|\b(when|once|as soon as)\b[^.?!]*,? (i'll|i will)\b|\bstays? open until\b|\b(is|are) still (running|building|working|reviewing|drafting|going)\b/;
// A wait on him isn't a wait on something else. Reporting to him is.
const TELL_HIM = /\b(tell|show|ping|bring|send|message|let) you\b|\b(report|reply) (back )?to you\b/g;
const WAIT_ON_HIM = /\b(nothing|nobody|no one)\b|\byou(r|'ve|'re|'ll)?\b(?! (the|a) (report|result|summary))|\bdimokritos\b/;
// A header line that is only "Questions" / "Decision(s) needed" etc.
const ASK_HEADER = /^[#*_\s]*(open |pending )?(questions?|decisions?( needed| to make| pending)?)[*_\s:]*$/;
// Grilling-skill markers: "❓ **Q1** - ..." question lines, "**Q2** - ..."
// lines (not "Q2 and Q3 noted"), and "➡️ <recommended answer>" lines when the message has a Q marker.
const GRILL_QUESTION = /^(\u2753|[*_]*q\d+[*_]*\s*[-\u2013\u2014:])/;
const GRILL_ANSWER = /^\u27a1/;
// The communication-tip skill appends "---\n**Tip:** ..." after everything,
// including questions. It never asks him anything, and it can be long enough
// to push the real questions out of the tail window.
const TIP_BLOCK = /\n\s*-{3,}\s*\n\s*[*_]*tip:?[*_]*:?\s[\s\S]*$/i;

// Done phrases, matched per sentence of the last 2 non-empty lines.
const SELF_CLOSE = /\b(this|the) (tab|session) (closes|will close|is closing)\b[^.]*?\b(when|once|as soon as|after|at the end of) this (turn|reply|message)( (ends|finishes|is done))?/;
// The tab is handing over or closing itself now: the successor owns every
// ask, mail and open PR, so nothing is lost by closing (rule H).
// A self-close counts only next to a session it started: a lone self-close
// with a decision for him still needs him.
// First person only: "tire-v2 handed over to a new session" is a peer's
// handoff, and a quoted example isn't one.
const HANDOFF = /(^|[.!:] |, so |, and )(i('ve| have)? )?handed (it |this( work)? |everything )?(off|over) to a (fresh|new) (tab|session)\b|(^|[.!] )the new (tab|session) (has )?confirmed\b/;
const STARTED_SUCCESSOR = /\b(i )?(started|opened|spawned) (one |a )?(new|fresh) (session|tab)\b|\bhandoff file\b/;
const DONE_PHRASE = /\bnothing (else )?(is )?(left )?(open|pending)\b|\bno open loops?\b|\bsafe to close\b|\bhanded off to a (fresh|new) tab\b/;
// A condition or contrast in the same sentence means it isn't done yet.
const NOT_YET = /\b(once|when|after|until|as soon as|if|but|except|unless|not|never|no longer)\b|n't safe/;
// "Closing now." / "This tab closes now.": said on the way out. Kept out of
// SELF_CLOSE, which also feeds rule H and would skip the ask and close checks.
const CLOSING_NOW = /^closing (this (tab|session) )?now[.!]?$|\b(this|the) (tab|session) (closes|is closing) now[.!]?$/;
// "Nothing needed from you right now", "You don't need to do anything yet".
// The whole sentence, so "... from you until the build ends" isn't one.
const NOT_NEEDED = /^(nothing|no action)( else| more)?( is|'s)? (needed|required) from you( (right )?now| yet| here| at the moment| for now)?[.!]?$|^(you don't|you do not) need to do anything( else)?( (right )?now| yet| here| at the moment| for now)?[.!]?$|^i (don't|do not) need anything( else)? from you( (right )?now| yet| here| at the moment| for now)?[.!]?$/;
// A mention of his go in passing ("I'll ask for your go when it's done"). An
// explicit "nothing needed" beats these, never a question or "needs your go".
const GO_MENTION = /\bi('ll| will)\b[^.?!]*\bask (you )?for your (go|ok)\b|\bwaits? (on|for) your (go|ok) and\b/gi;
// Asks his working agreement uses without a "?" or one of ASK_PHRASE's words.
// They block a done phrase only; optional offers ("say the word", "if you
// want, I can") don't.
const DONE_BLOCKER = /\bfor you to decide\b|\bdecide:|\bone ask\b|\bup to you\b|\bwaiting for your\b|\bstill needs? your\b|\bneeds? you\b|\byou('ll| will)? (still )?(need|have) to\b/;
// "Once you've answered, ... Reply ok and I'll close this session": the
// close is promised for later, so it isn't done yet.
const CONDITIONAL = /\b(once|when|after|until|unless|as soon as|if)\b/;
const PATH_LINE = /^[`'"]?(\/|~\/|file:\/\/)\S*[`'"]?$/;

function normalize(s) {
  return s.replace(/[‘’]/g, "'").toLowerCase();
}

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

/** The line of the message's tail that asks him something, or ''. Code
 *  blocks, a trailing Tip block and the close phrase (itself a request, but
 *  for "done") are skipped. */
function stripNoise(msg) {
  return msg.replace(/```[\s\S]*?```/g, '').replace(TIP_BLOCK, '');
}

function askLine(msg, whole = false) {
  if (typeof msg !== 'string' || !msg) return '';
  const withoutCode = stripNoise(msg);
  const grilled = /\u2753|^[*_]*q\d+\b/im.test(withoutCode);
  const tail = whole ? withoutCode : withoutCode.slice(-ASK_TAIL_CHARS);
  const lines = tail.split('\n').map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = normalize(lines[i]).replace(normalize(CLOSE_PHRASE), '');
    if (QUESTION_LINE.test(line) || QUESTION_THEN_REC.test(line) || ASK_PHRASE.test(line)
      || ASK_HEADER.test(line) || GRILL_QUESTION.test(line) || (grilled && GRILL_ANSWER.test(line))) {
      return lines[i];
    }
  }
  return '';
}

/** The close phrase's own sentence and the one before it, if either sets a
 *  condition ("once you've answered", "after X"), else ''. */
function conditionalClose(msg) {
  const text = normalize(stripNoise(msg));
  const at = text.indexOf(normalize(CLOSE_PHRASE));
  if (at < 0) return '';
  const line = text.slice(text.lastIndexOf('\n', at) + 1, at + CLOSE_PHRASE.length);
  const sentences = line.split(/(?<=[.!?:;])\s+/).filter(Boolean);
  const near = sentences.slice(-2).join(' ');
  return CONDITIONAL.test(near.replace(normalize(CLOSE_PHRASE), '')) ? near : '';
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

/** What this message leaves open for him, or '': an ask anywhere in it, or
 *  the close promised under a condition. */
function openLoop(msg) {
  const text = stripNoise(msg);
  const ask = askLine(text, true);
  if (ask) return ask;
  return conditionalClose(msg);
}

/** A question from an earlier stop that he hasn't replied to, or ''. */
function earlierAsk(msg, entries) {
  for (const prev of earlierStops(entries)) {
    if (prev === msg) continue; // this stop's own summary, already written
    const ask = askLine(prev);
    if (ask) return ask;
  }
  return '';
}

/** The sentence near the end that waits on something other than him, or ''. */
function waitLine(msg) {
  const text = stripNoise(msg);
  if (askLine(text, true) || DONE_BLOCKER.test(normalize(text))) return '';
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !PATH_LINE.test(l));
  for (const line of lines.slice(-3).reverse()) {
    for (const sentence of line.split(/(?<=[.!?;])\s+/)) {
      const n = normalize(sentence);
      if (WAIT_SAID.test(n) && !WAIT_ON_HIM.test(n.replace(TELL_HIM, ''))) return sentence;
    }
  }
  return '';
}

/** The sentence of the last 2 lines that says he isn't needed, or ''. List
 *  items don't count: there it's about that item only. */
function notNeededLine(msg) {
  const lines = stripNoise(msg).split('\n').map(l => l.trim()).filter(l => l && !PATH_LINE.test(l));
  for (const line of lines.slice(-2)) {
    if (/^([-*]|\d+[.)])\s/.test(line)) continue;
    const hit = line.split(/(?<=[.!?])\s+/).find(s => NOT_NEEDED.test(normalize(s).replace(/\*/g, '')));
    if (hit) return hit;
  }
  return '';
}

/** The line of the last 2 that says the session is finished, or ''. */
function doneLine(msg) {
  if (typeof msg !== 'string' || !msg) return '';
  const text = stripNoise(msg);
  if (askLine(text, true) || DONE_BLOCKER.test(normalize(text))) return '';
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !PATH_LINE.test(l));
  for (const line of lines.slice(-2)) {
    for (const sentence of normalize(line).split(/(?<=[.!?:;])\s+/)) {
      const self = SELF_CLOSE.test(sentence);
      const rest = sentence.replace(SELF_CLOSE, 'closes');
      if ((self || CLOSING_NOW.test(sentence) || DONE_PHRASE.test(rest)) && !NOT_YET.test(rest)) return line;
    }
  }
  return '';
}

/** The line saying this tab already handed over or closes now, or ''. */
function handoffLine(msg) {
  if (typeof msg !== 'string' || !msg) return '';
  const lines = stripNoise(msg).split('\n').map(l => l.trim());
  const hit = lines.find(l => HANDOFF.test(normalize(l)));
  if (hit) return hit;
  if (!STARTED_SUCCESSOR.test(normalize(msg))) return '';
  return lines.find(l => SELF_CLOSE.test(normalize(l))) || '';
}

function asksUser(msg) {
  return askLine(msg) !== '';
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

/**
 * @param {object} payload Stop hook stdin
 * @param {object[]} entries transcript entries of the turn (may be empty)
 * @param {{mail?: object[]}} [opts] mail: what pendingMail returned
 */
function classifyStop(payload, entries, opts = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const msg = typeof p.last_assistant_message === 'string' ? p.last_assistant_message : '';
  const turn = Array.isArray(entries) ? entries.filter(e => e && typeof e === 'object') : [];
  const handoff = handoffLine(msg);
  if (handoff) return { state: 'done', reason: 'handoff', detail: cap(handoff) };

  const notNeeded = notNeededLine(msg);
  const ask = askLine(notNeeded ? msg.replace(GO_MENTION, '') : msg) || earlierAsk(msg, turn);
  if (ask) return { state: 'needs-you', reason: 'stop', detail: cap(ask), openAsk: true };

  const tasks = Array.isArray(p.background_tasks) ? p.background_tasks : [];
  const crons = Array.isArray(p.session_crons) ? p.session_crons : [];
  if (tasks.length > 0 || crons.length > 0) {
    const first = tasks.find(t => t && t.description) || crons.find(c => c && (c.prompt || c.description));
    const detail = first ? cap(first.description || first.prompt) : '';
    return { state: 'waiting', reason: 'background', detail };
  }

  // An offer to close with nothing open beats unanswered mail (his call,
  // 2026-12-10): mail sent before it is a report, not a wait. If the peer
  // closes, nothing was lost; the close check still runs in hook.js.
  const offersClose = normalize(msg).includes(normalize(CLOSE_PHRASE));
  if (offersClose && !openLoop(msg)) {
    return { state: 'done', reason: 'close-phrase', detail: cap(firstLine(msg)) };
  }

  const mail = opts.mail || pendingMail(turn);
  if (mail.length > 0) {
    return { state: 'waiting', reason: 'peer', detail: cap(`reply from ${mail[mail.length - 1].to}`) };
  }

  const closing = normalize(msg).includes(normalize(CLOSE_PHRASE));
  const finished = closing ? firstLine(msg) : doneLine(msg);
  if (closing || finished) {
    const open = openLoop(msg);
    if (open) return { state: 'needs-you', reason: 'stop', detail: cap(open) };
    return { state: 'done', reason: closing ? 'close-phrase' : 'done-phrase', detail: cap(finished) };
  }
  const wait = notNeeded || (msg ? waitLine(msg) : '');
  if (wait) return { state: 'waiting', reason: 'said', detail: cap(wait) };
  return { state: 'needs-you', reason: 'stop', detail: firstLine(msg) };
}

module.exports = { classifyStop, pendingMail, entryOrigin, asksUser, CLOSE_PHRASE, MAX_DETAIL };
