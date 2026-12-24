const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { WIN_SOUND_EXIT } = require('../lib/sounds');

// A normal PowerShell exit after WPF's MediaPlayer sometimes never ends (6 of 18 plays on one PC),
// so both Windows players must kill their own process as the very last step.
test('Windows sound scripts end by killing their own process, after everything else', () => {
  assert.match(WIN_SOUND_EXIT, /GetCurrentProcess\(\)\.Kill\(\)$/);
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sounds.js'), 'utf8');
  const hook = fs.readFileSync(path.join(__dirname, '..', 'hook.js'), 'utf8');
  assert.match(lib, /\$\{WIN_SOUND_EXIT\}`\.trim\(\);/);
  assert.match(hook, /Remove-Item -LiteralPath[^\n]*\\n\$\{WIN_SOUND_EXIT\}`;/);
});

test('no Windows player waits for the duration without a deadline', () => {
  for (const file of ['lib/sounds.js', 'hook.js']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const line of text.split('\n').filter((l) => l.includes('while (-not $p.NaturalDuration'))) {
      assert.match(line, /\$deadline/, file);
    }
  }
});
