// test/tmp.js — one temp folder per test file, deleted when the file is done.
//
// Everything made under os.tmpdir() lands in it, also by a process the test starts.
// Without it each run of the suite left its folders behind, hundreds by 2026-12-30.
// A test that makes temp folders requires this first; test/helpers.js does already.
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-test-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = root;
process.on('exit', () => {
  // Windows refuses while a process the test started still has a file open there.
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}
});
