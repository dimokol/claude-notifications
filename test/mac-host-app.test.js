const { test } = require('node:test');
const assert = require('node:assert');
const {
  appBundleFromExecPath,
  findHostAppBundle,
  isCodeFamilyBundle,
  foreignHostApp
} = require('../lib/mac-host-app');

const VSCODE = '/Applications/Visual Studio Code.app';
const ITERM = '/Applications/iTerm.app';

// Real chains captured from `ps -A -o pid=,ppid=,comm=` on macOS, nearest first.
const itermChain = [
  { pid: 900, name: '/opt/homebrew/bin/node' },
  { pid: 800, name: '/bin/sh' },
  { pid: 700, name: '/Users/u/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude' },
  { pid: 600, name: '-zsh' },
  { pid: 500, name: '/usr/bin/login' },
  { pid: 400, name: '/Users/u/Library/Application Support/iTerm2/iTermServer-3.7.9' },
  { pid: 300, name: `${ITERM}/Contents/MacOS/iTerm2` },
  { pid: 1, name: '/sbin/launchd' }
];

const vscodeChain = [
  { pid: 900, name: 'node' },
  { pid: 700, name: 'claude' },
  { pid: 600, name: '/bin/zsh' },
  { pid: 500, name: `${VSCODE}/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)` },
  { pid: 400, name: `${VSCODE}/Contents/MacOS/Code` },
  { pid: 1, name: '/sbin/launchd' }
];

const fakeFs = (dirs) => ({
  statSync(p) {
    if (!dirs.includes(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return { isDirectory: () => true };
  }
});
const codeFs = fakeFs([`${VSCODE}/Contents/Resources/app/bin`]);

// path.join writes these .app paths with backslashes on Windows, where no app bundle exists.
const MAC_PATHS = { skip: process.platform === 'win32' };

test('appBundleFromExecPath takes the outermost bundle', () => {
  assert.strictEqual(appBundleFromExecPath(`${ITERM}/Contents/MacOS/iTerm2`), ITERM);
  assert.strictEqual(appBundleFromExecPath(vscodeChain[3].name), VSCODE);
  assert.strictEqual(
    appBundleFromExecPath('/Users/u/Applications/IntelliJ IDEA.app/Contents/MacOS/idea'),
    '/Users/u/Applications/IntelliJ IDEA.app'
  );
});

test('appBundleFromExecPath rejects non-bundle and non-string names', () => {
  assert.strictEqual(appBundleFromExecPath('/bin/zsh'), '');
  assert.strictEqual(appBundleFromExecPath('-zsh'), '');
  assert.strictEqual(appBundleFromExecPath('iTerm.app/Contents/MacOS/iTerm2'), '');
  assert.strictEqual(appBundleFromExecPath(undefined), '');
});

test('findHostAppBundle skips the bundled claude binary itself', () => {
  assert.strictEqual(findHostAppBundle(itermChain, 700), ITERM);
});

test('findHostAppBundle searches the whole chain when claude is not found', () => {
  assert.strictEqual(findHostAppBundle(vscodeChain, 0), VSCODE);
  assert.strictEqual(findHostAppBundle(vscodeChain, 12345), VSCODE);
});

test('findHostAppBundle returns empty when no ancestor is bundled (tmux/SSH)', () => {
  const tmux = [
    { pid: 900, name: 'node' },
    { pid: 700, name: 'claude' },
    { pid: 600, name: '-zsh' },
    { pid: 500, name: '/opt/homebrew/bin/tmux' },
    { pid: 1, name: '/sbin/launchd' }
  ];
  assert.strictEqual(findHostAppBundle(tmux, 700), '');
  assert.strictEqual(findHostAppBundle([], 0), '');
  assert.strictEqual(findHostAppBundle(null, 0), '');
});

test('isCodeFamilyBundle checks for the Resources/app/bin CLI dir', MAC_PATHS, () => {
  assert.strictEqual(isCodeFamilyBundle(VSCODE, codeFs), true);
  assert.strictEqual(isCodeFamilyBundle(ITERM, codeFs), false);
  assert.strictEqual(isCodeFamilyBundle('', codeFs), false);
});

test('foreignHostApp returns the terminal app for an iTerm session', () => {
  assert.strictEqual(foreignHostApp(itermChain, 700, codeFs), ITERM);
});

test('foreignHostApp keeps the editor path for a VS Code session', MAC_PATHS, () => {
  assert.strictEqual(foreignHostApp(vscodeChain, 700, codeFs), '');
});

test('foreignHostApp keeps the editor path when the host is unknown', () => {
  assert.strictEqual(foreignHostApp([{ pid: 700, name: 'claude' }], 700, codeFs), '');
});
