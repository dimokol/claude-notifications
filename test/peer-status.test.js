require('./helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { peerGone } = require('../lib/peer-status');

test('gone only when every holder of the name closed', () => {
  const says = (rows) => () => JSON.stringify(rows);
  assert.equal(peerGone('x', says([{ status: 'closed' }])), true);
  assert.equal(peerGone('x', says([{ status: 'closed' }, { status: 'live' }])), false);
  assert.equal(peerGone('x', says([])), false);
  assert.equal(peerGone('x', () => { throw new Error('no cli'); }), false);
  assert.equal(peerGone('x'), false); // no agent-chat in the sandboxed home
});
