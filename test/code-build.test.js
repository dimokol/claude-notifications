'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  classifyBuild,
  schemeForBinaryName,
  cliForBinaryName,
  resolveCodeCli,
  detectSessionHost
} = require('../lib/code-build');

const node = (name, i = 0) => ({ pid: 100 + i, ppid: 101 + i, name });

test('classifyBuild identifies each build from its binary basename', () => {
  assert.equal(classifyBuild('Code.exe'), 'stable');
  assert.equal(classifyBuild('Code - Insiders.exe'), 'insiders');
  assert.equal(classifyBuild('VSCodium.exe'), 'vscodium');
  assert.equal(classifyBuild('Codium.exe'), 'vscodium');
  assert.equal(classifyBuild('Cursor.exe'), 'cursor');
  assert.equal(classifyBuild('Windsurf.exe'), 'windsurf');
  assert.equal(classifyBuild('explorer.exe'), null);
  assert.equal(classifyBuild(''), null);
  assert.equal(classifyBuild(undefined), null);
});

test('classifyBuild is case-insensitive and basename-only', () => {
  assert.equal(classifyBuild('code - insiders.EXE'), 'insiders');
  assert.equal(classifyBuild('C:\\Program Files\\Microsoft VS Code Insiders\\Code - Insiders.exe'), 'insiders');
});

test('schemeForBinaryName maps the build to its URI scheme (this is the #4 fix)', () => {
  assert.equal(schemeForBinaryName('Code.exe'), 'vscode');
  assert.equal(schemeForBinaryName('Code - Insiders.exe'), 'vscode-insiders');
  assert.equal(schemeForBinaryName('VSCodium.exe'), 'vscodium');
  assert.equal(schemeForBinaryName('Cursor.exe'), 'cursor');
  assert.equal(schemeForBinaryName('Windsurf.exe'), 'windsurf');
});

test('schemeForBinaryName falls back to vscode (Stable) when unknown', () => {
  assert.equal(schemeForBinaryName('some-shell.exe'), 'vscode');
  assert.equal(schemeForBinaryName(''), 'vscode');
  assert.equal(schemeForBinaryName(undefined), 'vscode');
  assert.equal(schemeForBinaryName('x', 'vscode-insiders'), 'vscode-insiders');
});

test('cliForBinaryName maps each build to its CLI command', () => {
  assert.equal(cliForBinaryName('Code.exe'), 'code');
  assert.equal(cliForBinaryName('Code - Insiders.exe'), 'code-insiders');
  assert.equal(cliForBinaryName('VSCodium.exe'), 'codium');
  assert.equal(cliForBinaryName('Cursor.exe'), 'cursor');
  assert.equal(cliForBinaryName('Windsurf.exe'), 'windsurf');
  assert.equal(cliForBinaryName('explorer.exe'), null);
});

test('resolveCodeCli: Insiders binary maps to code-insiders without a probe', () => {
  assert.equal(resolveCodeCli({ binaryName: 'Code - Insiders.exe' }), 'code-insiders');
});

test('resolveCodeCli: trusts the mapping when the probe confirms presence', () => {
  const probe = (cli) => cli === 'code-insiders';
  assert.equal(resolveCodeCli({ binaryName: 'Code - Insiders.exe', probe }), 'code-insiders');
});

test('resolveCodeCli: mapped CLI absent on PATH falls through to an available one', () => {
  const probe = (cli) => cli === 'code';
  assert.equal(resolveCodeCli({ binaryName: 'Code - Insiders.exe', probe }), 'code');
});

test('resolveCodeCli: no binary name picks first available in preference order', () => {
  const probe = (cli) => cli === 'codium' || cli === 'cursor';
  assert.equal(resolveCodeCli({ probe }), 'codium');
});

test('resolveCodeCli: nothing on PATH returns the fallback', () => {
  const none = () => false;
  assert.equal(resolveCodeCli({ binaryName: 'Code - Insiders.exe', probe: none }), 'code');
  assert.equal(resolveCodeCli({ probe: none }), 'code');
  assert.equal(resolveCodeCli({ probe: none, fallback: 'code-insiders' }), 'code-insiders');
});

test('resolveCodeCli: empty opts returns code', () => {
  assert.equal(resolveCodeCli(), 'code');
  assert.equal(resolveCodeCli({}), 'code');
});

test('detectSessionHost returns extension when claude is directly parented by a VS Code build', () => {
  for (const editor of ['Code.exe', 'Code - Insiders.exe', 'Cursor.exe', 'VSCodium.exe', 'Windsurf.exe']) {
    assert.strictEqual(detectSessionHost([node('node.exe'), node('claude.exe', 1), node(editor, 2)]), 'extension', editor);
  }
});

test('detectSessionHost matches claude and editor names case-insensitively', () => {
  assert.strictEqual(detectSessionHost([node('node.exe'), node('CLAUDE.EXE', 1), node('code.exe', 2)]), 'extension');
});

test('detectSessionHost matches path-qualified names', () => {
  const chain = [node('node.exe'), node('C:\\x\\claude.exe', 1), node('C:\\y\\Code.exe', 2)];
  assert.strictEqual(detectSessionHost(chain), 'extension');
});

test('detectSessionHost returns terminal when a shell sits between claude and the editor', () => {
  const chain = [node('node.exe'), node('claude.exe', 1), node('pwsh.exe', 2), node('Code.exe', 3)];
  assert.strictEqual(detectSessionHost(chain), 'terminal');
});

test('detectSessionHost returns terminal when there is no claude node', () => {
  assert.strictEqual(detectSessionHost([node('node.exe'), node('Code.exe', 1)]), 'terminal');
});

test('detectSessionHost returns terminal when claude is the last node', () => {
  assert.strictEqual(detectSessionHost([node('node.exe'), node('claude.exe', 1)]), 'terminal');
});

test('detectSessionHost returns terminal for empty or non-array input', () => {
  assert.strictEqual(detectSessionHost([]), 'terminal');
  assert.strictEqual(detectSessionHost(null), 'terminal');
});

// --- GitHub #14: macOS/Linux panel sessions and the entrypoint signal ---

const MAC_HELPER = product =>
  `/Applications/${product}.app/Contents/Frameworks/${product} Helper (Plugin).app/Contents/MacOS/${product} Helper (Plugin)`;
const PANEL_CLAUDE = '/Users/u/.vscode/extensions/anthropic.claude-code-2.1.345-darwin-arm64/resources/native-binary/claude';

test('detectSessionHost: macOS panel session (claude parented by the extension host helper) is extension', () => {
  for (const product of ['Code', 'Code - Insiders', 'Cursor', 'VSCodium', 'Windsurf']) {
    const chain = [node('node'), node('/bin/sh', 1), node(PANEL_CLAUDE, 2), node(MAC_HELPER(product), 3)];
    assert.strictEqual(detectSessionHost(chain), 'extension', product);
  }
});

test('detectSessionHost: macOS integrated-terminal session stays terminal', () => {
  // Real chain captured on macOS: claude <- zsh <- Code Helper (pty host) <- Code.
  const chain = [
    node('node'), node('claude', 1), node('/bin/zsh', 2),
    node('/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper', 3),
    node('/Applications/Visual Studio Code.app/Contents/MacOS/Code', 4)
  ];
  assert.strictEqual(detectSessionHost(chain), 'terminal');
});

test('detectSessionHost: a non-editor plugin helper is not an editor', () => {
  const chain = [node('node'), node('claude', 1), node(MAC_HELPER('Brave Browser'), 2)];
  assert.strictEqual(detectSessionHost(chain), 'terminal');
});

test('detectSessionHost: Linux panel session (claude parented by the editor binary) is extension', () => {
  for (const bin of ['code', 'code-insiders', 'codium', 'cursor', 'windsurf', '/usr/share/code/code']) {
    const chain = [node('node'), node('claude', 1), node(bin, 2)];
    assert.strictEqual(detectSessionHost(chain), 'extension', bin);
  }
});

test('detectSessionHost: CLAUDE_CODE_ENTRYPOINT=claude-vscode means extension whatever the chain', () => {
  const env = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
  // claudeCode.claudeProcessWrapper puts a wrapper between the editor and claude.
  const wrapped = [node('node'), node('claude', 1), node('/usr/local/bin/my-wrapper', 2), node(MAC_HELPER('Code'), 3)];
  assert.strictEqual(detectSessionHost(wrapped, env), 'extension');
  assert.strictEqual(detectSessionHost([], env), 'extension');
  assert.strictEqual(detectSessionHost(null, env), 'extension');
});

test('detectSessionHost: other entrypoints leave the decision to the chain', () => {
  const shellChain = [node('node'), node('claude', 1), node('/bin/zsh', 2), node(MAC_HELPER('Code'), 3)];
  const panelChain = [node('node'), node('claude', 1), node(MAC_HELPER('Code'), 2)];
  for (const value of ['cli', 'sdk-ts', 'claude-desktop', '', undefined]) {
    const env = { CLAUDE_CODE_ENTRYPOINT: value };
    assert.strictEqual(detectSessionHost(shellChain, env), 'terminal', String(value));
    assert.strictEqual(detectSessionHost(panelChain, env), 'extension', String(value));
  }
});

test('detectSessionHost never reads process.env implicitly', () => {
  const saved = process.env.CLAUDE_CODE_ENTRYPOINT;
  process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-vscode';
  try {
    assert.strictEqual(detectSessionHost([node('node'), node('claude', 1), node('/bin/zsh', 2)]), 'terminal');
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
    else process.env.CLAUDE_CODE_ENTRYPOINT = saved;
  }
});

test('macOS/Linux editor names do not change the Windows build mapping', () => {
  // classifyBuild feeds the Windows toast launch scheme; it must stay .exe-only.
  assert.strictEqual(classifyBuild(MAC_HELPER('Code')), null);
  assert.strictEqual(classifyBuild('code'), null);
  assert.strictEqual(schemeForBinaryName(MAC_HELPER('Code - Insiders')), 'vscode');
});

test('detectSessionHost: a claude nested under another claude ignores the inherited entrypoint', () => {
  // `claude -p` run by a panel session's Bash tool inherits claude-vscode but
  // is not the panel session; the chain decides (as before #14).
  const env = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
  const nested = [
    node('node'), node('claude', 1), node('/bin/zsh', 2),
    node(PANEL_CLAUDE, 3), node(MAC_HELPER('Code'), 4)
  ];
  assert.strictEqual(detectSessionHost(nested, env), 'terminal');
});
