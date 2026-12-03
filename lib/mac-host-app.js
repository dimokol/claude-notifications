// lib/mac-host-app.js — which macOS app hosts this Claude session?
//
// The hooks are global (~/.claude/settings.json), so sessions running in
// iTerm, Terminal, a JetBrains IDE or any other app fire them too. A banner
// click that opens the VS Code workspace sends those users to the wrong app;
// it should bring forward the app the session actually runs in.
//
// macOS `ps -o comm=` reports full executable paths, so the host is the
// nearest ancestor ABOVE the claude process whose path runs through a `.app`
// bundle. Two traps:
//   - The native Claude CLI can itself live in a bundle
//     (~/.local/share/claude/ClaudeCode.app/Contents/MacOS/claude), so the
//     search starts above it.
//   - The OUTERMOST bundle in the path is the app: VS Code's terminals hang
//     off ".../Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/...".

'use strict';

const fs = require('fs');
const path = require('path');

/** '/Applications/X.app/Contents/MacOS/x' → '/Applications/X.app', else ''. */
function appBundleFromExecPath(execPath) {
  if (typeof execPath !== 'string') return '';
  const m = execPath.match(/^(\/.*?\.app)\//);
  return m ? m[1] : '';
}

/**
 * The outermost `.app` bundle of the nearest ancestor above `claudePid`.
 * When `claudePid` isn't in the chain the whole chain is searched.
 * Returns '' when no ancestor runs from a bundle (tmux, SSH, launchd).
 */
function findHostAppBundle(chain, claudePid) {
  const list = Array.isArray(chain) ? chain : [];
  const claudeIndex = claudePid ? list.findIndex(n => n && n.pid === claudePid) : -1;
  for (const node of list.slice(claudeIndex + 1)) {
    const bundle = appBundleFromExecPath(node && node.name);
    if (bundle) return bundle;
  }
  return '';
}

// Every VS Code-family build (Stable, Insiders, VSCodium, Cursor, Windsurf)
// ships its CLI under Contents/Resources/app/bin; other Electron apps pack
// their code into app.asar instead.
function isCodeFamilyBundle(bundle, fsLike = fs) {
  if (!bundle) return false;
  try {
    return fsLike.statSync(path.join(bundle, 'Contents', 'Resources', 'app', 'bin')).isDirectory();
  } catch (_) {
    return false;
  }
}

/**
 * The bundle a banner click should raise INSTEAD of the editor workspace,
 * or '' to keep the editor click path (session runs in a VS Code-family
 * editor, or the host can't be identified).
 */
function foreignHostApp(chain, claudePid, fsLike = fs) {
  const bundle = findHostAppBundle(chain, claudePid);
  if (!bundle || isCodeFamilyBundle(bundle, fsLike)) return '';
  return bundle;
}

module.exports = {
  appBundleFromExecPath,
  findHostAppBundle,
  isCodeFamilyBundle,
  foreignHostApp
};
