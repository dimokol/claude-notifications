// lib/declared-status.js — the status a session states about itself in the
// last line of its reply:
//
//   Status: needs you
//   Status: waiting on <what>
//   Status: done
//
// Why (2026-12-23): the tab mark used to be guessed from the reply's wording
// by about 25 regexes, and four rounds of fixes didn't stop the wrong marks.
// The session knows; it says so. The rule text lives in the user's CLAUDE.md.
//
// A question it asked earlier keeps the mark until the user replies, whatever
// the later status lines say. On a line of its own, in the reply or in any text
// it writes while it works, a session can say what became of it
// (hook-user-prompt.js tells it so when it wakes up):
//
//   Settled: <question>    answered somewhere else, or it no longer matters
//   Can wait: <question>   still open, but the session goes on without it
//
// Why (2026-12-26): one tab showed a question for 71 minutes and 16 replies
// after it was settled. The session knew, and had no way to say it. In 10,939
// texts from before the lines existed, none had such a line for another reason.

// The communication-tip skill adds "---\n**Tip:** ..." after everything.
const TIP_BLOCK = /\n\s*-{3,}\s*\n\s*[*_]*tip:?[*_]*:?\s[\s\S]*$/i;
const STATUS_LINE = /^[\s*_`]*status:[\s*_`]*(?:(needs you)|waiting (?:on|for) (.*[^\s*_`.])|(done))[\s*_`.]*$/i;

const EARLIER_QUESTION = /^[\s*_`]*(settled|can wait)[*_]*:[\s*_`]*(\S.*?)[\s*_`]*$/i;
// "Settled: nothing yet", "Settled: not yet, ...", "Can wait: no", or the reminder's own "<the question>".
const NO_QUESTION = /^((none|nothing|n\/a|not)\b|no([,.]|$)|<)/i;
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
// "waiting on your answer". Of 2405 real waits, the ones that start like this and
// mean him elsewhere all name the tab he is needed in.
const ON_HIM = /^(you|your (answer|go|ok|okay|reply|decision|choice|pick|call|word))\b(?!.*\b(tab|session)\b)/i;

// A question mark, not the "?" inside a web address (2026-12-25: 7 of 344 previews were a link).
const ASKS = /\?(?![\w=&./?])/;
// A quiet status with a question to him above it is overruled.
const ENDS_WITH_QUESTION = /\?[\s*_)"'`\u201d]*$/;
// His question format: "❓ **Q1** ..." or "Ship it? I recommend yes." Also "Look it up? I'd say
// yes" (2026-12-24: two of those under a "done"), but not "Why? I'd forgotten the flag."
const QUESTION_MARKER = /^[\s*_#>-]*\u2753|\?[\s*_)"'`\u201d(]*(i['\u2019]?d? recommend|i['\u2019]d (say|let|go|do|pick|keep|leave|wait)\b|recommended\b|my pick\b|\u27a1)/i;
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
    if (m) return { status: m[1] ? 'needs-you' : m[3] ? 'done' : 'waiting', what: m[2] || '', ...earlierQuestions(withoutTip(text.slice(0, at).trimEnd())) };
  }
  return { status: '', what: '', ...(declares ? earlierQuestions(withoutTip(all)) : { settled: '', canWait: '', body: withoutTip(all) }) };
}

/** Takes the "Settled" and "Can wait" lines out of a text, except in code blocks. */
function earlierQuestions(text) {
  const said = { settled: '', canWait: '' };
  let block = ''; // the fence that opened the code block we're in
  const body = text.split('\n').filter(line => {
    const fence = FENCE.exec(line);
    if (block) {
      if (fence && fence[1].startsWith(block) && !fence[2].trim()) block = '';
      return true;
    }
    if (fence) { block = fence[1]; return true; }
    const m = EARLIER_QUESTION.exec(line);
    if (!m) return true;
    const kind = /^s/i.test(m[1]) ? 'settled' : 'canWait';
    if (!NO_QUESTION.test(m[2])) said[kind] = said[kind] || m[2];
    return false;
  }).join('\n').trimEnd();
  return { ...said, body };
}

/** The line of the reply that asks him something, or ''. Without a status line
 *  (declared false) one that sounds like an errand of his counts too. */
function leftForHim(body, declared = false) {
  const text = body.replace(/```[\s\S]*?```/g, '').trimEnd();
  const lines = (t) => t.split('\n').map(l => l.trim()).filter(Boolean);
  const lastParagraph = text.split(/\n\s*\n/).pop();
  return lines(lastParagraph).find(l => ENDS_WITH_QUESTION.test(l)) || lines(text).find(l => QUESTION_MARKER.test(l)) ||
    (!declared && lines(text).find(l => ERRAND.test(l))) || '';
}

/** A line to show in `max` characters: all of it, or from the sentence that asks when its
 *  first question stands further in. Always a piece of the line: the reply is found by it. */
function questionPart(line, max) {
  const at = line.search(ASKS);
  if (at < max) return line;
  const before = [...line.slice(0, at).matchAll(/[.!][*_)"'`\u201d]*\s+/g)].pop();
  return before ? line.slice(before.index + before[0].length) : line;
}

/** Whether a reply with this status can't go on without his answer to the question in it. */
function holdsUp({ status, what }) {
  return status !== 'waiting' || ON_HIM.test(what);
}

module.exports = { parseStatus, leftForHim, holdsUp, questionPart, ASKS };
