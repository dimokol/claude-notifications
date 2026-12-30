const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { getLogPath, sessionTitle, logTransition, removeLog, TAIL_CHARS } = require('../lib/attention-log');
const { suspectOf, audit, format, readLog } = require('../scripts/attention-audit');

const tmp = fs.mkdtempSync(path.join(sandboxHome, 'transcripts-'));
function transcript(name, records) {
  const f = path.join(tmp, name);
  fs.writeFileSync(f, records.map(r => JSON.stringify(r)).join('\n') + '\n');
  return f;
}
function readLines(file = getLogPath()) {
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
}
function reset() {
  fs.rmSync(path.dirname(getLogPath()), { recursive: true, force: true });
}

test('the log lives next to the state files', () => {
  assert.equal(getLogPath(), path.join(sandboxHome, '.claude-shared', 'session-attention', 'log.jsonl'));
});

test('title: the latest custom title wins', () => {
  const f = transcript('t1.jsonl', [
    { type: 'custom-title', customTitle: 'Old name' },
    { type: 'user', message: { role: 'user', content: 'fix the login bug\nmore' } },
    { type: 'custom-title', customTitle: 'Tab-mark transition log' }
  ]);
  assert.equal(sessionTitle(f), 'Tab-mark transition log');
});

test('title: else the first line of the first real prompt, short', () => {
  const f = transcript('t2.jsonl', [
    { type: 'user', isMeta: true, message: { content: 'meta caveat' } },
    { type: 'user', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', message: { content: [{ type: 'text', text: 'Why does ridebly show ⚠ after closing?\nDetails…' }] } }
  ]);
  assert.equal(sessionTitle(f), 'Why does ridebly show ⚠ after closing?');
  const long = transcript('t3.jsonl', [{ type: 'user', message: { content: 'x'.repeat(200) } }]);
  assert.equal(sessionTitle(long).length, 80);
});

test('title: missing or empty transcript gives empty string', () => {
  assert.equal(sessionTitle(''), '');
  assert.equal(sessionTitle(path.join(tmp, 'nope.jsonl')), '');
});

test('field shape of a Stop line', () => {
  reset();
  const f = transcript('t4.jsonl', [{ type: 'custom-title', customTitle: 'Ridebly checkout' }]);
  const msg = 'a'.repeat(500) + ' Closing this session now.';
  const wrote = logTransition({
    sessionId: 's-1', previous: { state: 'working', reason: 'prompt' },
    next: { state: 'needs-you', reason: 'stop', detail: 'Closing this session now.', declares: true },
    event: 'Stop', cwd: '/p/ridebly', transcriptPath: f, lastMessage: msg, now: 1000
  });
  assert.equal(wrote, true);
  const [e] = readLines();
  assert.deepEqual(Object.keys(e), ['ts', 'sessionId', 'title', 'project', 'event', 'from', 'to', 'state', 'reason', 'detail', 'tail']);
  assert.equal(e.ts, new Date(1000).toISOString());
  assert.equal(e.title, 'Ridebly checkout');
  assert.equal(e.project, '/p/ridebly');
  assert.equal(e.from, 'working/prompt');
  assert.equal(e.to, 'needs-you/stop');
  assert.equal(e.tail.length, TAIL_CHARS);
  assert.ok(e.tail.endsWith('Closing this session now.'));
});

test('only a changed mark is logged', () => {
  reset();
  const base = { sessionId: 's-2', event: 'Stop', cwd: '/p' };
  assert.equal(logTransition({ ...base, previous: null, next: { state: 'working', reason: 'prompt', declares: true } }), true);
  assert.equal(logTransition({ ...base, previous: { state: 'working', reason: 'prompt' }, next: { state: 'working', reason: 'prompt' } }), false);
  assert.equal(logTransition({ ...base, previous: { state: 'needs-you', reason: 'question' }, next: { state: 'needs-you', reason: 'stop', declares: true } }), true);
  assert.equal(logTransition({ ...base, sessionId: '', previous: null, next: { state: 'done', reason: 'x', declares: true } }), false);
  const lines = readLines();
  assert.equal(lines.length, 2);
  assert.equal(lines[0].from, '');
  assert.equal(lines[0].tail, '');
});

test('rotates to log.1.jsonl at the size limit, replacing the old one', () => {
  reset();
  const dir = path.dirname(getLogPath());
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'log.1.jsonl'), 'ancient\n');
  fs.writeFileSync(getLogPath(), 'x'.repeat(200) + '\n');
  logTransition({ sessionId: 's-3', previous: null, next: { state: 'done', reason: 'declared', declares: true }, maxBytes: 100 });
  assert.equal(fs.readFileSync(path.join(dir, 'log.1.jsonl'), 'utf8'), 'x'.repeat(200) + '\n');
  const lines = readLines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].sessionId, 's-3');
  // below the limit, it appends
  logTransition({ sessionId: 's-4', previous: null, next: { state: 'done', reason: 'declared', declares: true }, maxBytes: 10000 });
  assert.equal(readLines().length, 2);
});

test('a failed write returns false and never throws', () => {
  reset();
  const dir = path.dirname(getLogPath());
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(dir, 'a file where the dir should be');
  try {
    assert.equal(logTransition({ sessionId: 's-5', previous: null, next: { state: 'done', reason: 'x', declares: true } }), false);
  } finally {
    fs.rmSync(dir, { force: true });
  }
  assert.equal(logTransition({ sessionId: 's-6', previous: null, next: null }), false);
});

test('a session that never wrote a status line leaves no line', () => {
  reset();
  const base = { sessionId: 's-7', event: 'Stop', lastMessage: 'Added the page.' };
  assert.equal(logTransition({ ...base, previous: { state: 'working', reason: 'prompt' }, next: { state: 'needs-you', reason: 'undeclared' } }), false);
  assert.equal(fs.existsSync(getLogPath()), false);
  assert.equal(logTransition({ ...base, previous: { state: 'working', reason: 'prompt' }, next: { state: 'done', reason: 'declared', declares: true } }), true);
  assert.equal(logTransition({ ...base, previous: { state: 'done', reason: 'declared', declares: true }, next: { state: 'working', reason: 'prompt' } }), true, 'a prompt says nothing about lines, the file does');
});

test('removeLog takes both log files and leaves the state files', () => {
  reset();
  const dir = path.dirname(getLogPath());
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['log.jsonl', 'log.1.jsonl', 's-1.json']) fs.writeFileSync(path.join(dir, f), '{}');
  removeLog();
  assert.deepEqual(fs.readdirSync(dir), ['s-1.json']);
  reset();
  removeLog(); // nothing there: no throw
});

// --- audit ---

const line = (state, reason, tail, extra = {}) => ({
  ts: '2026-12-16T14:00:00.000Z', sessionId: '46257596-aaaa', title: 'Ridebly checkout', project: '/p/ridebly',
  event: 'Stop', from: 'working/prompt', to: `${state}/${reason}`, state, reason, detail: '', tail, ...extra
});

test('audit: a missing, overruled or expired status is listed', () => {
  for (const reason of ['undeclared', 'raised', 'stale']) assert.equal(suspectOf(line('needs-you', reason, 'x')), reason);
  assert.equal(suspectOf(line('needs-you', 'stop', 'Should I push?\n\nStatus: needs you')), null);
});

test('audit: a quiet mark with a question near the end is listed, others are not', () => {
  assert.equal(suspectOf(line('waiting', 'said', 'Should I also bump it? It can wait.\n\nStatus: waiting on CI')), 'quiet-question');
  assert.equal(suspectOf(line('done', 'declared', 'All merged.\n\nStatus: done')), null);
  assert.equal(suspectOf(line('waiting', 'said', 'See https://x.dev/a?b=1\n\nStatus: waiting on CI')), null);
  assert.equal(suspectOf(line('working', 'prompt', '')), null);
  assert.equal(suspectOf(line('needs-you', 'question', '')), null);
});

test('audit: groups, --since filter and readable output', () => {
  const entries = [
    line('needs-you', 'undeclared', 'Closing this session now.'),
    line('needs-you', 'undeclared', 'Done with the refactor.', { ts: '2026-12-01T10:00:00.000Z' }),
    line('working', 'prompt', '')
  ];
  const r = audit(entries, { since: Date.parse('2026-12-10T00:00:00Z') });
  assert.equal(r.scanned, 2);
  assert.equal(r.groups.undeclared.length, 1);
  assert.equal(r.groups.raised.length, 0);
  const out = format(r);
  assert.match(out, /2 mark changes read, 1 to look at\./);
  assert.match(out, /Ridebly checkout/);
});

test('audit: reads both log files in time order and skips bad lines', () => {
  const a = path.join(tmp, 'a.jsonl');
  const b = path.join(tmp, 'b.jsonl');
  fs.writeFileSync(a, JSON.stringify(line('done', 'x', '', { ts: '2026-12-02T00:00:00Z' })) + '\nnot json\n');
  fs.writeFileSync(b, JSON.stringify(line('done', 'y', '', { ts: '2026-12-01T00:00:00Z' })) + '\n');
  const got = readLog([a, b, path.join(tmp, 'missing.jsonl')]);
  assert.deepEqual(got.map(e => e.reason), ['y', 'x']);
});
