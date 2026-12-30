// lib/same-question.js — the user answers a question in one tab while another tab
// waits for him with the same one. The session he answered is told so, once, and
// passes his words on. Only for sessions that write status lines.
//
// Why (2026-12-29): he answered a question in one tab at 11:57. A second tab asked
// him the same thing again at 12:04, and he had to answer twice.
//
// It costs tokens to be wrong here, so it stays out of the way (2026-12-30: one
// message to every session woke them all for nothing):
//   - nothing is sent from here, and no other tab is touched or woken
//   - it names one tab, the best match, and asks for one direct message
//   - the questions have to share the words that say what they are about. In a week
//     of 350 answers this gave 20 notes, 19 of them right. A match missed costs him
//     one answer, as before.
// Each note is in the log as "SameQuestion". A file named same-question-off next to
// the state files switches it off.

const fs = require('fs');
const path = require('path');
const { getAttentionDir, readAttentionState } = require('./attention-state');
const { ASKS, withoutCode, unquoted } = require('./declared-status');
const { openSessions } = require('./peer-status');

const MAX_PARTS = 20;
const MAX_PART = 300; // characters
const MIN_WORD = 3;

// Words that stand in any question a session asks. Two questions that share only these
// are about different things: "May I push the ... branch?"
const COMMON = `the and for you your yours that this with are was but not can may have has had its one two three all any more than
  then them they there here when what which who how why does did done will would should could shall let lets also only into onto
  over under after before again still now first next each other another same these those both between about just like make made
  take takes use used using get got give keep know think see look looks way new old too very much many some such own per out off
  yes rec recommend recommended recommendation pick say said tell want need needs answer question reply open closed close wait
  waiting ready finished finish start started build built change changed right wrong good fine okay commit committed push pushed
  pull request merge merged review reviewed branch branches main dev worktree repo github private install installed publish
  published release released version test tests tested check checks checked run runs session tab file files folder local copy
  delete remove clean send sent message anything else everything something nothing without because once until while today tomorrow
  later note page list part number small word step whether since from backup exists machine deployed`;

function stem(word) {
  return word.length > 4 ? word.replace(/(ings?|ed|es|s)$/, '') : word.replace(/s$/, '');
}
const COMMON_STEMS = new Set(COMMON.split(/\s+/).map(stem));

/** The words that say what a question is about. A name in backticks is one word, so two
 *  questions about one branch don't match by its name alone. */
function subject(text) {
  const words = text.replace(/`[^`]*`/g, name => name.replace(/[^\p{L}\p{N}#]+/gu, '')).toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}#]+/gu) || [];
  return new Set(words.filter(w => w.length >= MIN_WORD || /\d\d/.test(w) || /\d[a-z]|[a-z]\d/.test(w)).map(stem).filter(w => !COMMON_STEMS.has(w)));
}

/** The questions in a reply, one by one, each with the options listed under it. */
function questionsIn(body) {
  const blocks = [];
  let gap = true; // an empty line, or a rule or a table, since the last block
  for (const raw of withoutCode(body).split('\n')) {
    const line = raw.trim();
    if (!line || /^(-{3,}|\|)/.test(line)) { gap = true; continue; }
    if (/^[\s*_]*(\d+[.)]|Q\d+|❓)|^#|^\*\*/.test(line) || (gap && !/^[-*•] /.test(line)) || blocks.length === 0) blocks.push(line);
    else blocks[blocks.length - 1] += ` ${line}`;
    gap = false;
  }
  return blocks.map(t => t.replace(/https?:\/\/\S+|(^|\s)\/[\w.-]+\/\S+/g, ' ').trim()).filter(t => ASKS.test(unquoted(t)))
    .map(t => t.replace(/^[\s*_❓]*(\d+[.)]|Q\d+[.:]?)?[\s*_]*/, '').slice(0, MAX_PART)).slice(0, MAX_PARTS);
}

/** The best pair of questions about the same thing, or null. */
function match(mine, theirs) {
  let best = null;
  for (const a of mine) {
    const A = subject(a);
    for (const b of theirs) {
      const B = subject(b);
      const shared = [...A].filter(w => B.has(w)).length;
      const score = shared / Math.min(A.size, B.size) || 0;
      if (!(shared >= 5 && score >= 0.6) && !(shared >= 7 && score >= 0.45)) continue;
      if (shared / (A.size + B.size - shared) < 0.25) continue; // a short question inside a long one about more
      if (!best || score > best.score) best = { mine: a, question: b, score };
    }
  }
  return best;
}

function parts(state) {
  return state && state.declares && Array.isArray(state.asks) ? state.asks.flatMap(q => (q && Array.isArray(q.parts) ? q.parts : [])) : [];
}

/** The one other open tab that waits with a question he answers here, or null.
 *  was: this session's state from before his message. */
function sameQuestionElsewhere(sessionId, was, sessions = openSessions) {
  const mine = parts(was);
  if (mine.length === 0 || fs.existsSync(path.join(getAttentionDir(), 'same-question-off'))) return null;
  let best = null;
  for (const { id, name } of sessions()) {
    if (id === sessionId) continue;
    const found = match(mine, parts(readAttentionState(id)));
    if (found && (!best || found.score > best.score)) best = { ...found, id, title: name || '' };
  }
  return best;
}

/** What the session he answered is told. chat: the other one's agent-chat name, or null. */
function sharedNote({ title, question }, chat) {
  const how = chat ? `agent-chat, to \`${chat.name}\` in project \`${chat.project}\`` : `SendMessage, to "${title}"`;
  return `The tab "${title}" is waiting for the user with what looks like a question they just answered here: "${question.replace(/\*+/g, '').slice(0, 160).trim()}". ` +
    `If their message answers that one too, send that tab one direct message with their exact words (${how}), never a broadcast. ` +
    'It is information for that tab, not an approval to commit, push, merge or delete. If it is a different question, do nothing and don\'t mention this.';
}

module.exports = { questionsIn, match, sameQuestionElsewhere, sharedNote };
