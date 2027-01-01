// lib/declared-status.js — the status a session states about itself in the
// last line of its reply:
//
//   Status: needs you: <what>
//   Status: waiting on <what>
//   Status: done
//
// "Status: needs you" alone is fine too, and a remark in brackets may follow any of
// them. Why <what> (2026-12-28): 106 of 448 replies that needed him had no question
// in them, so the notification showed their first line.
//
// Why (2026-12-23): the tab mark used to be guessed from the reply's wording
// by about 25 regexes, and four rounds of fixes didn't stop the wrong marks.
// The session knows; it says so. The rule text lives in the user's CLAUDE.md.
//
// A question it asked keeps the mark until the user replies, whatever the status
// lines say. On a line of its own, in the reply or in any text it writes while
// it works, a session can take it back (hook-user-prompt.js tells it so when it
// wakes up):
//
//   Settled: <question>    answered somewhere else, put off for later, or it no longer matters
//
// Why (2026-12-26): one tab showed a question for 71 minutes and 16 replies
// after it was settled. The session knew, and had no way to say it. In 10,939
// texts from before the line existed, none had such a line for another reason.
//
// "Can wait: <question>" took the mark off too, from 3.12.0 to 3.12.1. Tabs that
// learned it then still write it. It only says that a question is open.

// The communication-tip skill adds "---\n**Tip:** ..." after everything.
const TIP_BLOCK = /\n\s*-{3,}\s*\n\s*[*_]*tip:?[*_]*:?\s[\s\S]*$/i;
const STATUS_LINE = /^[\s*_`]*status:[\s*_`]*(?:(needs you)(?:[*_`]*:(?:[\s*_`]*(.*[^\s*_`.:]))?)?|waiting (?:on|for) (.*[^\s*_`.])|(done))(?:[\s*_`]*\(.*\))?[\s*_`.]*$/i;

// "needs you: ok to close this tab" is a finished session's offer to close, so it counts as
// done (2026-12-30: "This is a done"). Only when the line asks for nothing else.
const ONLY_CLOSING = /^(?:your )?(?:ok|okay) to close (?:this|the|my) (?:tab|session)$/i;

const EARLIER_QUESTION = /^[\s*_`]*(settled|can wait)[*_]*:[\s*_`]*(\S.*?)[\s*_`]*$/i;
// "Settled: nothing yet", "Settled: not yet, ...", "Can wait: no", or the reminder's own "<the question>".
const NO_QUESTION = /^((none|nothing|n\/a|not)\b|no([,.]|$)|<)/i;
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
// "waiting on your answers in LookMac's tab": the questions above it are asked there,
// unless one says "here" (2026-12-27: "One question for you here: ...").
const ASKED_ELSEWHERE = /(^|; )your (\w+ )?(answers?|go|ok|okay|reply|decisions?|choices?|picks?|call|word|yes)\b.*\b(tab|session)\b/i;

// A question mark, not the "?" inside a web address (2026-12-25: 7 of 344 previews were a link).
const ASKS = /\?(?![\w=&./?])/;
// A quiet status with a question to him above it is overruled.
const ENDS_WITH_QUESTION = /\?[\s*_)"'`\u201d]*$/;
const NEAR_END = 600; // characters
// His question format: "❓ **Q1** ..." or "Ship it? I recommend yes." Also "Look it up? I'd say
// yes" (2026-12-24: two of those under a "done"), but not "Why? I'd forgotten the flag."
const QUESTION_MARKER = /^[\s*_#>-]*\u2753|\?[\s*_)"'`\u201d(]*(i['\u2019]?d? recommend|i['\u2019]d (say|let|go|do|pick|keep|leave|wait)\b|recommended\b|my pick\b|\u27a1)/i;
// Also his format: a numbered question, or one behind a label ("**Question for you:** may I
// ...? It needs ..."). Not one that the reply answers itself: "1. **Is it slower?** No."
const NUMBERED = /^[\s*_]*\d+[.)]/;
const LABELLED = /^[^.?!]*\b((for|from) you|still open|one (more )?question|your (pick|call|choice))\b/i;
const ANSWERED = /\?[\s*_)]*(yes|no|not)\b/i;
// "In LookMac's tab: may MX5 delete its 3.85 GB?" and "... Answer in the "Look lane" tab."
const IN_ANOTHER_TAB = /^[^?]*\bin (?!this\b)[^?:]*\btab\b|\banswer in (?!this\b)[^.?]*\btab\b/i;
// "Then I'll ask you one thing: is this the quality you want?" comes later, and "the new tab
// will ask you ...?" in another tab. Why (2026-12-31): both marked a tab where he had nothing to answer.
const ANNOUNCED = /(^|[.!?][*_)"'`\u201d]*\s+)(?:[^.?!]|\.(?=\S))*\b(?:I['\u2019]ll|will) (?:\w+ )?ask you\b(?:[^.?!]|\.(?=\S))*\?/gi;
// Wording that sounds like an errand of his, for replies without a status line only. Under a
// declared status it was wrong every time (14 replies, 2026-12-23 to 25): "still with you" and
// "a clean-up list waiting for you" were about another tab, another place, or a quote.
const ERRAND = /\bstill (with|on|for) you\b|\bwait(s|ing)? (for|on) you\b|\bopen on your side\b|\b(one|two|three|four|five|\d+) things? (still )?(for|from) you\b|\bneeds? your (go|ok|answer|decision)\b/i;

/** @returns {{status: ''|'needs-you'|'waiting'|'done', what: string, settled: string, canWait: string, body: string}}
 *  settled and canWait: what those lines say, '' without one.
 *  status '' when the reply has no status line; body is the reply without it
 *  and without the lines on earlier questions. declares: the session writes
 *  status lines, so those lines count in a text without one too. */
function parseStatus(msg, declares = false) {
  const all = typeof msg === 'string' ? msg.trimEnd() : '';
  const withoutTip = (t) => t.replace(TIP_BLOCK, '').trimEnd();
  // The line belongs above the Tip block, but sometimes comes after it.
  for (const text of [all, withoutTip(all)]) {
    const at = text.lastIndexOf('\n') + 1;
    const m = STATUS_LINE.exec(text.slice(at));
    if (m && ONLY_CLOSING.test(m[2] || '')) return { status: 'done', what: '', ...earlierQuestions(withoutTip(text.slice(0, at).trimEnd())) };
    if (m) return { status: m[1] ? 'needs-you' : m[4] ? 'done' : 'waiting', what: m[2] || m[3] || '', ...earlierQuestions(withoutTip(text.slice(0, at).trimEnd())) };
  }
  return { status: '', what: '', ...(declares ? earlierQuestions(withoutTip(all)) : { settled: '', canWait: '', body: withoutTip(all) }) };
}

/** Per line of a text, whether it belongs to a code block. */
function inCode(lines) {
  let block = ''; // the fence that opened the block we're in
  return lines.map(line => {
    const fence = FENCE.exec(line);
    if (!block) {
      if (fence) block = fence[1];
      return !!fence;
    }
    if (fence && fence[1].startsWith(block) && !fence[2].trim()) block = '';
    return true;
  });
}

/** Takes the "Settled" and "Can wait" lines out of a text, except in code blocks. */
function earlierQuestions(text) {
  const said = { settled: '', canWait: '' };
  const all = text.split('\n');
  const code = inCode(all);
  const body = all.filter((line, i) => {
    const m = code[i] ? null : EARLIER_QUESTION.exec(line);
    if (!m) return true;
    const kind = /^s/i.test(m[1]) ? 'settled' : 'canWait';
    if (!NO_QUESTION.test(m[2])) said[kind] = said[kind] || m[2];
    return false;
  }).join('\n').trimEnd();
  return { ...said, body };
}

function withoutCode(body) {
  const all = body.split('\n');
  const code = inCode(all);
  return all.filter((_, i) => !code[i]).join('\n').trimEnd();
}

function lines(text) {
  return text.split('\n').map(l => l.trim()).filter(Boolean);
}

/** The last line near the end of the reply that asks him something, or ''. For sessions that
 *  never write a status line: nothing else says that a turn next to background work needs him. */
function askedNearEnd(body) {
  const text = withoutCode(body);
  const start = text.lastIndexOf('\n', text.length - NEAR_END) + 1; // whole lines, or a quote loses its mark
  return lines(text.slice(start)).reverse().find(l => ENDS_WITH_QUESTION.test(unquoted(l)) || asksHim(unquoted(l))) || '';
}

/** The line of the reply that asks him something, or ''. Without a status line
 *  (declared false) one that sounds like an errand of his counts too. */
function leftForHim(body, declared = false) {
  const text = withoutCode(body);
  const lastParagraph = text.split(/\n\s*\n/).pop();
  const here = (l) => !declared || !IN_ANOTHER_TAB.test(l) || /\bhere\b/i.test(l);
  const said = (l) => declared ? unquoted(l).replace(ANNOUNCED, '$1') : unquoted(l);
  return lines(lastParagraph).find(l => ENDS_WITH_QUESTION.test(said(l)) && here(l)) || lines(text).find(l => QUESTION_MARKER.test(said(l)) && here(l)) ||
    lines(text).find(l => declared ? asksHim(said(l)) && here(l) : ERRAND.test(l)) || '';
}

/** A line in his format that he has to answer. */
function asksHim(line) {
  return ASKS.test(line) && (NUMBERED.test(line) || LABELLED.test(line)) && !ANSWERED.test(line);
}

/** A line without what it quotes: a question in there is somebody else's, or a text on a button. */
function unquoted(line) {
  return line.startsWith('>') ? '' : line.replace(/"[^"]*"|\u201c[^\u201d]*\u201d|`[^`]*`/g, '""');
}

/** The question a finished reply leaves with him, or ''. */
function askedHere({ status, what, body }) {
  const left = leftForHim(body, !!status);
  return status === 'waiting' && ASKED_ELSEWHERE.test(what) && !/\bhere\b/i.test(left) ? '' : left;
}

/** A line to show in `max` characters: all of it, or from the sentence that asks when its
 *  first question stands further in. Always a piece of the line: the reply is found by it. */
function questionPart(line, max) {
  const at = line.search(ASKS);
  if (at < max) return line;
  const before = [...line.slice(0, at).matchAll(/[.!][*_)"'`\u201d]*\s+/g)].pop();
  return before ? line.slice(before.index + before[0].length) : line;
}

module.exports = { parseStatus, leftForHim, askedHere, askedNearEnd, questionPart, withoutCode, unquoted, ASKS, ASKED_ELSEWHERE };
