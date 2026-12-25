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

// A quiet status with a question or an errand of his above it is overruled. The first real day
// had 2 replies in 20 that said "waiting" and still listed an errand of his
// ("**Still with you:** send the reply", "Two things still wait for you").
const ENDS_WITH_QUESTION = /\?[\s*_)"'`\u201d]*$/;
// His question format: "❓ **Q1** ..." or "Ship it? I recommend yes." Also "Look it up? I'd say
// yes" (2026-12-24: two of those under a "done"), but not "Why? I'd forgotten the flag."
const QUESTION_MARKER = /^[\s*_#>-]*\u2753|\?[\s*_)"'`\u201d(]*(i['\u2019]?d? recommend|i['\u2019]d (say|let|go|do|pick|keep|leave|wait)\b|recommended\b|my pick\b|\u27a1)/i;
const STILL_WITH_HIM = /\bstill (with|on|for) you\b|\bwait(s|ing)? (for|on) you\b|\bopen on your side\b/i;
// Looser wording, for replies without a status line only. Under a declared status it was wrong
// every time (4 marks on 2026-12-24): "needs your OK" and "two things from you" were about
// another tab, or a quote.
const NEEDS_HIM = /\b(one|two|three|four|five|\d+) things? (still )?(for|from) you\b|\bneeds? your (go|ok|answer|decision)\b/i;
// Another tab that waits for him is no errand in this one (3 false marks on 2026-12-24).
const IN_OTHER_TAB = /\b(another|other) (tab|session)s?\b((?!\b(but|and|while)\b)[^.!?;,])*?\b(wait(s|ing)? (for|on)|still (with|on|for)) you\b|\b(wait(s|ing)? (for|on)|still (with|on|for)) you in (its|their|another|the other|the `[^`]+`)( own)? (tab|session)s?\b/gi;
// Quoted or in backticks, those phrases are what the reply talks about (2 more false marks on
// 2026-12-24, in replies that explained this rule). An inch mark (27") opens no quote.
const QUOTED = /`[^`]*`|(?<!\w)"[^"]*"(?!\w)|\u201c[^\u201d]*\u201d/g;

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

/** The line of the reply that still waits on him, or ''. declared: the reply has a status line. */
function leftForHim(body, declared = false) {
  const text = body.replace(/```[\s\S]*?```/g, '').trimEnd();
  const lines = (t) => t.split('\n').map(l => l.trim()).filter(Boolean);
  const lastParagraph = text.split(/\n\s*\n/).pop();
  const isErrand = (l) => STILL_WITH_HIM.test(l) || (!declared && NEEDS_HIM.test(l));
  return lines(lastParagraph).find(l => ENDS_WITH_QUESTION.test(l)) || lines(text).find(l => QUESTION_MARKER.test(l) || isErrand(l.replace(IN_OTHER_TAB, '').replace(QUOTED, ''))) || '';
}

module.exports = { parseStatus, leftForHim };
