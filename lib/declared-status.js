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

// The communication-tip skill adds "---\n**Tip:** ..." after everything.
const TIP_BLOCK = /\n\s*-{3,}\s*\n\s*[*_]*tip:?[*_]*:?\s[\s\S]*$/i;
const STATUS_LINE = /^[\s*_`]*status:[\s*_`]*(?:(needs you)|waiting (?:on|for) (.*[^\s*_`.])|(done))[\s*_`.]*$/i;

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

/** @returns {{status: ''|'needs-you'|'waiting'|'done', what: string, body: string}}
 *  status '' when the reply has no status line; body is the reply without it. */
function parseStatus(msg) {
  const all = typeof msg === 'string' ? msg.trimEnd() : '';
  const withoutTip = (t) => t.replace(TIP_BLOCK, '').trimEnd();
  // The line belongs above the Tip block, but sometimes comes after it.
  for (const text of [all, withoutTip(all)]) {
    const at = text.lastIndexOf('\n') + 1;
    const m = STATUS_LINE.exec(text.slice(at));
    if (m) return { status: m[1] ? 'needs-you' : m[3] ? 'done' : 'waiting', what: m[2] || '', body: withoutTip(text.slice(0, at).trimEnd()) };
  }
  return { status: '', what: '', body: withoutTip(all) };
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

module.exports = { parseStatus, leftForHim, questionPart, ASKS };
