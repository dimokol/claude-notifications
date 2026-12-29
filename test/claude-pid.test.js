const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { findClaudePid } = require('../lib/claude-pid');

let n = 0;
/** A config dir with these markers: pid -> session id, or the file's raw text. */
function config(markers) {
  const dir = path.join(sandboxHome, `cfg-${++n}`);
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  for (const [pid, m] of Object.entries(markers)) {
    fs.writeFileSync(path.join(dir, 'sessions', `${pid}.json`), m.raw || JSON.stringify({ pid: Number(pid), sessionId: m }));
  }
  return dir;
}
// hook.js, the shell that ran it, Claude, the terminal's shell, VS Code.
const chain = [
  { pid: 31, name: 'node.exe' }, { pid: 26696, name: 'bash.exe' }, { pid: 1364, name: 'claude.exe' },
  { pid: 7448, name: 'pwsh.exe' }, { pid: 5, name: 'Code.exe' }
];

test('the process whose marker carries this session', () => {
  assert.equal(findClaudePid(chain, config({ 1364: 's-1' }), 's-1'), 1364);
});

test('a dead session\'s marker does not make the hook\'s own shell Claude', () => {
  // d8ff6862, 2026-12-29 02:54, Windows: 26696.json was left by a session that died on 12-24, cut off
  // and padded with null bytes. The hook's shell got that number, and the status line said "needs you".
  const left = JSON.stringify({ pid: 26696, sessionId: 'old' });
  assert.equal(findClaudePid(chain, config({ 26696: { raw: left + '\0'.repeat(48) }, 1364: 's-1' }), 's-1'), 1364);
  assert.equal(findClaudePid(chain, config({ 26696: 'old', 1364: 's-1' }), 's-1'), 1364);
});

test('no marker of this session: the process named claude, on Windows too', () => {
  assert.equal(findClaudePid(chain, config({ 26696: 'old' }), 's-1'), 1364);
  assert.equal(findClaudePid(chain, config({ 1364: { raw: '{"pid":13' } }), 's-1'), 1364, 'its marker is being written');
  assert.equal(findClaudePid([{ pid: 3, name: '-zsh' }, { pid: 4, name: '/opt/homebrew/bin/claude' }], config({}), 's-1'), 4);
});

test('Claude under another name: any readable marker', () => {
  const odd = [{ pid: 3, name: 'sh' }, { pid: 4, name: 'node' }];
  assert.equal(findClaudePid(odd, config({ 3: { raw: '{"pid":3}\0\0' }, 4: 'renamed' }), 's-1'), 4);
});

test('no Claude in the chain', () => {
  assert.equal(findClaudePid([{ pid: 3, name: 'bash.exe' }], config({}), 's-1'), 0);
  assert.equal(findClaudePid([], path.join(sandboxHome, 'missing'), 's-1'), 0);
});
