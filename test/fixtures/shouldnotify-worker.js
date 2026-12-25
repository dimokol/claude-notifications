
const { shouldNotify, advanceOnPrompt } = require('../../lib/stage-dedup');
const [workspaceRoot, sessionId, event, mode] = process.argv.slice(2);
if (mode === 'prompt') {
  advanceOnPrompt(workspaceRoot, sessionId);
  process.send({ notify: null });
} else {
  process.once('message', () => process.send(shouldNotify(workspaceRoot, sessionId, event), () => process.disconnect()));
  process.send('ready');
}
