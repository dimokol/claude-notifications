#!/usr/bin/env node
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};

// lib/state-paths.js
var require_state_paths = __commonJS({
  "lib/state-paths.js"(exports2, module2) {
    var crypto = require("crypto");
    var os = require("os");
    var path2 = require("path");
    function getStateRoot() {
      return path2.join(os.homedir(), ".claude", "focus-state");
    }
    function normalizeWorkspaceRoot(workspaceRoot) {
      let s = String(workspaceRoot).replace(/\\/g, "/");
      if (process.platform === "win32") {
        s = s.replace(/^([a-zA-Z]):/, (_m, d) => d.toLowerCase() + ":");
      }
      if (s.length > 1 && s.endsWith("/") && !s.endsWith(":/")) {
        s = s.slice(0, -1);
      }
      return s;
    }
    function hashWorkspace(workspaceRoot) {
      return crypto.createHash("sha1").update(normalizeWorkspaceRoot(workspaceRoot)).digest("hex").slice(0, 12);
    }
    function getStateDir2(workspaceRoot) {
      return path2.join(getStateRoot(), hashWorkspace(workspaceRoot));
    }
    function getSignalPath(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "signal");
    }
    function getClickedPath(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "clicked");
    }
    function getClaimedPath(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "claimed");
    }
    function getSessionsPath(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "sessions");
    }
    module2.exports = {
      getStateRoot,
      hashWorkspace,
      normalizeWorkspaceRoot,
      getStateDir: getStateDir2,
      getSignalPath,
      getClickedPath,
      getClaimedPath,
      getSessionsPath
    };
  }
});

// lib/stage-dedup.js
var require_stage_dedup = __commonJS({
  "lib/stage-dedup.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getStateDir: getStateDir2, getSessionsPath } = require_state_paths();
    var SESSIONS_PRUNE_MS = 60 * 60 * 1e3;
    var STAGE_ESCAPE_VALVE_MS = 3e3;
    var PR_NOTIFICATION_BURST_MS = 3e4;
    var LOCK_WAIT_MS = 1e3;
    var LOCK_SLEEP_MS = 5;
    var LOCK_STALE_MS = 2e3;
    function ensureDir(workspaceRoot) {
      const dir = getStateDir2(workspaceRoot);
      fs2.mkdirSync(dir, { recursive: true });
      return dir;
    }
    function sleepSync(ms) {
      try {
        const sab = new SharedArrayBuffer(4);
        const view = new Int32Array(sab);
        Atomics.wait(view, 0, 0, ms);
      } catch (_) {
        const until = Date.now() + ms;
        while (Date.now() < until) {
        }
      }
    }
    function acquireLock(workspaceRoot) {
      const dir = ensureDir(workspaceRoot);
      const lockPath = path2.join(dir, "dedup.lock");
      const deadline = Date.now() + LOCK_WAIT_MS;
      while (Date.now() < deadline) {
        try {
          fs2.writeFileSync(lockPath, String(process.pid), { flag: "wx" });
          return lockPath;
        } catch (err) {
          if (err.code !== "EEXIST") return null;
        }
        try {
          const stat = fs2.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
            try {
              fs2.unlinkSync(lockPath);
            } catch (_) {
            }
            continue;
          }
        } catch (_) {
          continue;
        }
        sleepSync(LOCK_SLEEP_MS);
      }
      return null;
    }
    function releaseLock(lockPath) {
      if (!lockPath) return;
      try {
        fs2.unlinkSync(lockPath);
      } catch (_) {
      }
    }
    function readSessions(workspaceRoot) {
      const p = getSessionsPath(workspaceRoot);
      try {
        const data = JSON.parse(fs2.readFileSync(p, "utf8"));
        return data && typeof data === "object" ? data : {};
      } catch (_) {
        return {};
      }
    }
    function writeSessions(workspaceRoot, map) {
      ensureDir(workspaceRoot);
      const now = Date.now();
      for (const key of Object.keys(map)) {
        const u = map[key] && map[key].updatedAt;
        if (typeof u === "number" && now - u > SESSIONS_PRUNE_MS) delete map[key];
      }
      const finalPath = getSessionsPath(workspaceRoot);
      const tmpPath = finalPath + ".tmp." + process.pid + "." + now;
      try {
        fs2.writeFileSync(tmpPath, JSON.stringify(map));
        fs2.renameSync(tmpPath, finalPath);
      } catch (_) {
        try {
          fs2.unlinkSync(tmpPath);
        } catch (_2) {
        }
      }
    }
    function shouldNotify(workspaceRoot, sessionId, currentEvent, currentHookEventName) {
      if (!sessionId) return { notify: true, stageId: null };
      const lock = acquireLock(workspaceRoot);
      try {
        const map = readSessions(workspaceRoot);
        const now = Date.now();
        let entry = map[sessionId];
        if (!entry) {
          entry = {
            stageId: 1,
            lastEvent: currentEvent,
            lastHookEventName: currentHookEventName || null,
            resolved: false,
            lastNotifiedAt: now,
            updatedAt: now
          };
          map[sessionId] = entry;
          writeSessions(workspaceRoot, map);
          return { notify: true, stageId: 1 };
        }
        const lastHook = entry.lastHookEventName;
        if ((lastHook === "PermissionRequest" || lastHook === "PreToolUse") && currentHookEventName === "Notification" && now - (entry.lastNotifiedAt || 0) < PR_NOTIFICATION_BURST_MS) {
          entry.lastEvent = currentEvent;
          entry.lastHookEventName = currentHookEventName;
          entry.updatedAt = now;
          writeSessions(workspaceRoot, map);
          return { notify: false, stageId: entry.stageId };
        }
        if (entry.lastEvent === null) {
          entry.lastEvent = currentEvent;
          entry.lastHookEventName = currentHookEventName || null;
          entry.resolved = false;
          entry.lastNotifiedAt = now;
          entry.updatedAt = now;
          writeSessions(workspaceRoot, map);
          return { notify: true, stageId: entry.stageId };
        }
        if (entry.resolved === true) {
          const lastAt2 = entry.lastNotifiedAt || 0;
          if (now - lastAt2 < STAGE_ESCAPE_VALVE_MS || currentHookEventName === "Notification") {
            entry.lastEvent = currentEvent;
            entry.lastHookEventName = currentHookEventName || entry.lastHookEventName || null;
            entry.updatedAt = now;
            writeSessions(workspaceRoot, map);
            return { notify: false, stageId: entry.stageId };
          }
          entry.stageId = (entry.stageId || 0) + 1;
          entry.lastEvent = currentEvent;
          entry.lastHookEventName = currentHookEventName || null;
          entry.resolved = false;
          entry.lastNotifiedAt = now;
          entry.updatedAt = now;
          writeSessions(workspaceRoot, map);
          return { notify: true, stageId: entry.stageId };
        }
        const lastAt = entry.lastNotifiedAt || 0;
        if (now - lastAt > STAGE_ESCAPE_VALVE_MS && currentHookEventName !== "Notification") {
          entry.stageId = (entry.stageId || 0) + 1;
          entry.lastEvent = currentEvent;
          entry.lastHookEventName = currentHookEventName || null;
          entry.resolved = false;
          entry.lastNotifiedAt = now;
          entry.updatedAt = now;
          writeSessions(workspaceRoot, map);
          return { notify: true, stageId: entry.stageId };
        }
        entry.lastEvent = currentEvent;
        entry.lastHookEventName = currentHookEventName || entry.lastHookEventName || null;
        entry.updatedAt = now;
        writeSessions(workspaceRoot, map);
        return { notify: false, stageId: entry.stageId };
      } finally {
        releaseLock(lock);
      }
    }
    function advanceOnPrompt2(workspaceRoot, sessionId) {
      if (!sessionId) return;
      const lock = acquireLock(workspaceRoot);
      try {
        const map = readSessions(workspaceRoot);
        const now = Date.now();
        const entry = map[sessionId] || { stageId: 0, lastEvent: null, lastHookEventName: null, resolved: false, lastNotifiedAt: 0, updatedAt: now };
        entry.stageId = (entry.stageId || 0) + 1;
        entry.lastEvent = null;
        entry.lastHookEventName = null;
        entry.resolved = false;
        entry.updatedAt = now;
        map[sessionId] = entry;
        writeSessions(workspaceRoot, map);
      } finally {
        releaseLock(lock);
      }
    }
    function markResolved(workspaceRoot, sessionId) {
      if (!sessionId) return;
      const lock = acquireLock(workspaceRoot);
      try {
        const map = readSessions(workspaceRoot);
        const entry = map[sessionId];
        if (!entry) return;
        entry.resolved = true;
        entry.updatedAt = Date.now();
        writeSessions(workspaceRoot, map);
      } finally {
        releaseLock(lock);
      }
    }
    module2.exports = {
      SESSIONS_PRUNE_MS,
      STAGE_ESCAPE_VALVE_MS,
      PR_NOTIFICATION_BURST_MS,
      LOCK_WAIT_MS,
      LOCK_STALE_MS,
      shouldNotify,
      advanceOnPrompt: advanceOnPrompt2,
      markResolved,
      _readSessions: readSessions,
      // Exposed for tests:
      acquireLock,
      releaseLock
    };
  }
});

// lib/attention-state.js
var require_attention_state = __commonJS({
  "lib/attention-state.js"(exports2, module2) {
    var fs2 = require("fs");
    var os = require("os");
    var path2 = require("path");
    var SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
    var CARRY_OVER = ["cwd", "configDir", "claudePid", "shellPid", "transcriptPath"];
    var STICKY = ["openAsk", "mail", "declares"];
    var NOTIFY_STATES = /* @__PURE__ */ new Set(["needs-you", "done"]);
    var STOP_REASONS = /* @__PURE__ */ new Set(["stop", "raised", "undeclared", "declared", "left-open", "peer-gone", "stale"]);
    function getAttentionDir() {
      return path2.join(os.homedir(), ".claude-shared", "session-attention");
    }
    function getAttentionPath(sessionId) {
      if (typeof sessionId !== "string" || !SAFE_ID.test(sessionId)) return null;
      return path2.join(getAttentionDir(), `${sessionId}.json`);
    }
    function readAttentionState(sessionId) {
      const p = getAttentionPath(sessionId);
      if (!p) return null;
      try {
        return JSON.parse(fs2.readFileSync(p, "utf8"));
      } catch (_) {
        return null;
      }
    }
    function writeAttentionState2(sessionId, fields, { now = Date.now() } = {}) {
      const p = getAttentionPath(sessionId);
      if (!p) return { written: false, previous: null };
      const previous = readAttentionState(sessionId);
      if (previous && Date.parse(previous.updatedAt) > now) return { written: false, previous };
      const f = fields || {};
      const state = {
        v: 1,
        sessionId,
        agent: "claude",
        state: f.state,
        reason: f.reason || "",
        detail: f.detail || ""
      };
      for (const key of CARRY_OVER) {
        const value = f[key] !== void 0 && f[key] !== null && f[key] !== "" && f[key] !== 0 ? f[key] : previous ? previous[key] : void 0;
        if (value !== void 0) state[key] = value;
      }
      for (const key of STICKY) {
        const value = f[key] !== void 0 ? f[key] : previous ? previous[key] : void 0;
        if (Array.isArray(value) ? value.length > 0 : value) state[key] = value;
      }
      if (f.staleAt) state.staleAt = f.staleAt;
      if (Array.isArray(f.peers) && f.peers.length > 0) state.peers = f.peers;
      state.updatedAt = new Date(now).toISOString();
      try {
        fs2.mkdirSync(path2.dirname(p), { recursive: true });
        const tmp = `${p}.${process.pid}.tmp`;
        fs2.writeFileSync(tmp, JSON.stringify(state));
        fs2.renameSync(tmp, p);
        return { written: true, previous };
      } catch (_) {
        return { written: false, previous };
      }
    }
    function shouldNotifyTransition(previous, next) {
      if (!next || !NOTIFY_STATES.has(next.state)) return false;
      if (previous && previous.openAsk && next.openAsk && STOP_REASONS.has(next.reason)) return false;
      if (previous && previous.state === next.state && previous.reason === next.reason && STOP_REASONS.has(next.reason)) {
        return false;
      }
      return true;
    }
    module2.exports = { getAttentionDir, getAttentionPath, readAttentionState, writeAttentionState: writeAttentionState2, shouldNotifyTransition };
  }
});

// lib/attention-log.js
var require_attention_log = __commonJS({
  "lib/attention-log.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getAttentionDir } = require_attention_state();
    var MAX_BYTES = 2 * 1024 * 1024;
    var TAIL_CHARS = 300;
    var TITLE_CHARS = 80;
    var SCAN_BYTES = 256 * 1024;
    function getLogPath() {
      return path2.join(getAttentionDir(), "log.jsonl");
    }
    function readChunk(file, fromEnd) {
      let fd;
      try {
        fd = fs2.openSync(file, "r");
        const size = fs2.fstatSync(fd).size;
        const len = Math.min(size, SCAN_BYTES);
        const buf = Buffer.alloc(len);
        fs2.readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
        return buf.toString("utf8");
      } catch (_) {
        return "";
      } finally {
        if (fd !== void 0) try {
          fs2.closeSync(fd);
        } catch (_) {
        }
      }
    }
    function parseLines(text) {
      const out = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line));
        } catch (_) {
        }
      }
      return out;
    }
    function promptText(content) {
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      const block = content.find((b) => b && b.type === "text" && typeof b.text === "string");
      return block ? block.text : "";
    }
    function shorten(text, max) {
      const one = text.replace(/\s+/g, " ").trim();
      return one.length > max ? one.slice(0, max - 1) + "\u2026" : one;
    }
    function sessionTitle(transcriptPath) {
      if (typeof transcriptPath !== "string" || !transcriptPath) return "";
      const tail = parseLines(readChunk(transcriptPath, true));
      for (let i = tail.length - 1; i >= 0; i--) {
        const o = tail[i];
        if (o && o.type === "custom-title" && typeof o.customTitle === "string" && o.customTitle.trim()) {
          return shorten(o.customTitle, TITLE_CHARS);
        }
      }
      for (const o of parseLines(readChunk(transcriptPath, false))) {
        if (!o || o.type !== "user" || o.isMeta || o.isSidechain || !o.message) continue;
        const text = promptText(o.message.content).trim();
        if (!text || text.startsWith("<")) continue;
        return shorten(text.split("\n")[0], TITLE_CHARS);
      }
      return "";
    }
    function tailOf(msg) {
      if (typeof msg !== "string" || !msg) return "";
      return msg.length > TAIL_CHARS ? msg.slice(-TAIL_CHARS) : msg;
    }
    function markChanged(previous, next) {
      if (!next) return false;
      if (!previous) return true;
      return previous.state !== next.state || previous.reason !== next.reason;
    }
    function logTransition2({ sessionId, previous, next, event, cwd, transcriptPath, lastMessage, now = Date.now(), maxBytes = MAX_BYTES }) {
      try {
        if (!sessionId || !markChanged(previous, next)) return false;
        const entry = {
          ts: new Date(now).toISOString(),
          sessionId,
          title: sessionTitle(transcriptPath),
          project: cwd || "",
          event: event || "",
          from: previous ? `${previous.state}/${previous.reason || ""}` : "",
          to: `${next.state}/${next.reason || ""}`,
          state: next.state,
          reason: next.reason || "",
          detail: next.detail || "",
          tail: tailOf(lastMessage)
        };
        const file = getLogPath();
        fs2.mkdirSync(path2.dirname(file), { recursive: true });
        try {
          if (fs2.statSync(file).size >= maxBytes) fs2.renameSync(file, path2.join(path2.dirname(file), "log.1.jsonl"));
        } catch (_) {
        }
        fs2.appendFileSync(file, JSON.stringify(entry) + "\n");
        return true;
      } catch (_) {
        return false;
      }
    }
    module2.exports = { getLogPath, sessionTitle, markChanged, logTransition: logTransition2, MAX_BYTES, TAIL_CHARS };
  }
});

// lib/host-optout.js
var require_host_optout = __commonJS({
  "lib/host-optout.js"(exports2, module2) {
    var SKIP_VARS = ["CLAUDE_NOTIFICATIONS_SKIP", "OCTOSHELL_AGENT"];
    var TRUTHY = /* @__PURE__ */ new Set(["1", "true", "yes", "on"]);
    function shouldSkipForHost2(env) {
      const e = env || process.env;
      for (const name of SKIP_VARS) {
        const raw = e[name];
        if (typeof raw !== "string") continue;
        if (TRUTHY.has(raw.trim().toLowerCase())) return true;
      }
      return false;
    }
    module2.exports = { shouldSkipForHost: shouldSkipForHost2, SKIP_VARS };
  }
});

// hook-user-prompt.js
var fs = require("fs");
var path = require("path");
var { getStateDir } = require_state_paths();
var { advanceOnPrompt } = require_stage_dedup();
var { writeAttentionState } = require_attention_state();
var { logTransition } = require_attention_log();
var { shouldSkipForHost } = require_host_optout();
(() => {
  if (shouldSkipForHost(process.env)) process.exit(0);
  const startedAt = Date.now();
  let sessionId = "";
  let input = {};
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8")) || {};
    sessionId = typeof input.session_id === "string" ? input.session_id : "";
  } catch (_) {
    process.exit(0);
  }
  if (!sessionId) process.exit(0);
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const homeDir = process.env.HOME || process.env.USERPROFILE || "";
  let workspaceRoot = projectDir;
  let searchDir = projectDir;
  while (searchDir !== path.dirname(searchDir)) {
    if (searchDir === homeDir) break;
    if (fs.existsSync(path.join(searchDir, ".vscode"))) {
      workspaceRoot = searchDir;
    }
    searchDir = path.dirname(searchDir);
  }
  fs.mkdirSync(getStateDir(workspaceRoot), { recursive: true });
  advanceOnPrompt(workspaceRoot, sessionId);
  const fromHim = !/^\s*(AGENT CHAT INBOX NOTIFICATION|Another Claude session sent a message|<(task-notification|cross-session-message|system-reminder)\b)/.test(typeof input.prompt === "string" ? input.prompt : "");
  const cwd = typeof input.cwd === "string" ? input.cwd : projectDir;
  const transcriptPath = typeof input.transcript_path === "string" ? input.transcript_path : void 0;
  const next = { state: "working", reason: "prompt" };
  const res = writeAttentionState(sessionId, {
    ...next,
    openAsk: fromHim ? false : void 0,
    cwd,
    configDir: process.env.CLAUDE_CONFIG_DIR || void 0,
    transcriptPath
  }, { now: startedAt });
  if (res.written) {
    logTransition({ sessionId, previous: res.previous, next, event: "UserPromptSubmit", cwd, transcriptPath, now: startedAt });
  }
})();
