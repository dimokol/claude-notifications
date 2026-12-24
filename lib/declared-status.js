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

// A quiet status with one of these above it is overruled. The first real day
// had 2 replies in 20 that said "waiting" and still listed an errand of his
// ("**Still with you:** send the reply", "Two things still wait for you").
const ENDS_WITH_QUESTION = /\?[\s*_)"'`\u201d]*$/;
// His question format: "❓ **Q1** ..." or "Ship it? I recommend yes."
const QUESTION_MARKER = /^[\s*_#>-]*\u2753|\?[\s*_)"'`\u201d(]*(i'?d? recommend|recommended\b|my pick\b|\u27a1)/i;
const LEFT_FOR_HIM = /\bstill (with|on|for) you\b|\bwait(s|ing)? (for|on) you\b|\b(one|two|three|four|five|\d+) things? (still )?(for|from) you\b|\bneeds? your (go|ok|answer|decision)\b|\bopen on your side\b/i;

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

/** The line of the reply that still waits on him, or ''. */
function leftForHim(body) {
  const text = body.replace(/```[\s\S]*?```/g, '').trimEnd();
  const lines = (t) => t.split('\n').map(l => l.trim()).filter(Boolean);
  const lastParagraph = text.split(/\n\s*\n/).pop();
  return lines(lastParagraph).find(l => ENDS_WITH_QUESTION.test(l)) || lines(text).find(l => QUESTION_MARKER.test(l) || LEFT_FOR_HIM.test(l)) || '';
}

module.exports = { parseStatus, leftForHim };
