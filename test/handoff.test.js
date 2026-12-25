const { sandboxHome } = require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { handedOffAt } = require('../lib/handoff');

const ACKS = path.join(sandboxHome, '.claude-shared', 'state', 'handoffs', 'acks');
const SID = '61424c0b-3e0b-4f28-a040-c141622d97d1';
function ack(name, at) {
  fs.mkdirSync(ACKS, { recursive: true });
  fs.writeFileSync(path.join(ACKS, name), '{}');
  fs.utimesSync(path.join(ACKS, name), at / 1000, at / 1000);
}

test('handed off once a successor confirmed it, at the latest confirmation', () => {
  assert.equal(handedOffAt(SID), 0, 'no handoffs on this machine');
  const at = Date.parse('2026-12-24T18:43:00Z');
  ack('2026-12-24-2043-61424c0b.json', at);
  ack('2026-12-24-1711-61424c0b.json', at - 1000);
  assert.equal(handedOffAt(SID), at);
});

test('another session\'s handoff, or no session id, is not this one\'s', () => {
  ack('2026-12-24-2043-6fed352e.json', Date.now());
  assert.equal(handedOffAt('9a5b301c-0000-0000-0000-000000000000'), 0);
  assert.equal(handedOffAt(''), 0);
  assert.equal(handedOffAt(undefined), 0);
});
