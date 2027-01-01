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
    var STICKY = ["openAsk", "ask", "asks", "told", "mail", "declares", "shells"];
    var NOTIFY_STATES = /* @__PURE__ */ new Set(["needs-you", "done"]);
    var STOP_REASONS = /* @__PURE__ */ new Set(["stop", "raised", "undeclared", "declared", "left-open", "peer-gone", "stale"]);
    function getAttentionDir() {
      return path2.join(os.homedir(), ".claude-shared", "session-attention");
    }
    function getAttentionPath(sessionId) {
      if (typeof sessionId !== "string" || !SAFE_ID.test(sessionId)) return null;
      return path2.join(getAttentionDir(), `${sessionId}.json`);
    }
    function readAttentionState2(sessionId) {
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
      const previous = readAttentionState2(sessionId);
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
      if (f.unansweredSince) state.unansweredSince = f.unansweredSince;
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
      if (previous && previous.openAsk && next.openAsk && STOP_REASONS.has(next.reason)) {
        if (!next.declares) return !next.quiet && !(previous.state === "needs-you" && STOP_REASONS.has(previous.reason));
        if (!previous.asks || !next.asks) return false;
        return !previous.asks.some((q) => next.asks.some((n) => n.text === q.text));
      }
      if (previous && previous.state === next.state && previous.reason === next.reason && STOP_REASONS.has(next.reason)) {
        return false;
      }
      return true;
    }
    module2.exports = { getAttentionDir, getAttentionPath, readAttentionState: readAttentionState2, writeAttentionState: writeAttentionState2, shouldNotifyTransition };
  }
});

// lib/attention-log.js
var require_attention_log = __commonJS({
  "lib/attention-log.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getAttentionDir } = require_attention_state();
    var MAX_BYTES = 5 * 1024 * 1024;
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
    function sessionTitle2(transcriptPath) {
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
    function logTransition2({ sessionId, previous, next, event, him, cwd, transcriptPath, lastMessage, now = Date.now(), maxBytes = MAX_BYTES }) {
      try {
        if (!sessionId || !markChanged(previous, next)) return false;
        if (!next.declares && !(previous && previous.declares)) return false;
        const entry = {
          ts: new Date(now).toISOString(),
          sessionId,
          title: sessionTitle2(transcriptPath),
          project: cwd || "",
          event: event || "",
          ...him && { him },
          // the user wrote, not a peer or a task
          from: previous ? `${previous.state}/${previous.reason || ""}` : "",
          to: `${next.state}/${next.reason || ""}`,
          state: next.state,
          reason: next.reason || "",
          detail: next.detail || "",
          tail: tailOf(lastMessage),
          ...next.lookup && { lookup: next.lookup }
          // agent-chat didn't answer who is open
        };
        append(entry, maxBytes);
        return true;
      } catch (_) {
        return false;
      }
    }
    function append(entry, maxBytes) {
      const file = getLogPath();
      fs2.mkdirSync(path2.dirname(file), { recursive: true });
      try {
        if (fs2.statSync(file).size >= maxBytes) fs2.renameSync(file, path2.join(path2.dirname(file), "log.1.jsonl"));
      } catch (_) {
      }
      fs2.appendFileSync(file, JSON.stringify(entry) + "\n");
    }
    function logSameQuestion2({ sessionId, transcriptPath, cwd, found, now = Date.now() }) {
      try {
        append({
          ts: new Date(now).toISOString(),
          sessionId,
          title: sessionTitle2(transcriptPath),
          project: cwd || "",
          event: "SameQuestion",
          other: found.id,
          otherTitle: found.title,
          mine: found.mine,
          theirs: found.question,
          score: Number(found.score.toFixed(2))
        }, MAX_BYTES);
      } catch (_) {
      }
    }
    function removeLog() {
      fs2.rmSync(path2.join(getAttentionDir(), "cases"), { recursive: true, force: true });
      for (const name of ["log.jsonl", "log.1.jsonl"]) fs2.rmSync(path2.join(getAttentionDir(), name), { force: true });
    }
    module2.exports = { getLogPath, sessionTitle: sessionTitle2, markChanged, logTransition: logTransition2, logSameQuestion: logSameQuestion2, removeLog, MAX_BYTES, TAIL_CHARS };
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

// lib/declared-status.js
var require_declared_status = __commonJS({
  "lib/declared-status.js"(exports2, module2) {
    var TIP_BLOCK = /\n\s*-{3,}\s*\n\s*[*_]*tip:?[*_]*:?\s[\s\S]*$/i;
    var STATUS_LINE = /^[\s*_`]*status:[\s*_`]*(?:(needs you)(?:[*_`]*:(?:[\s*_`]*(.*[^\s*_`.:]))?)?|waiting (?:on|for) (.*[^\s*_`.])|(done))(?:[\s*_`]*\(.*\))?[\s*_`.]*$/i;
    var ONLY_CLOSING = /^(?:your )?(?:ok|okay) to close (?:this|the|my) (?:tab|session)$/i;
    var EARLIER_QUESTION = /^[\s*_`]*(settled|can wait)[*_]*:[\s*_`]*(\S.*?)[\s*_`]*$/i;
    var NO_QUESTION = /^((none|nothing|n\/a|not)\b|no([,.]|$)|<)/i;
    var FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
    var ASKED_ELSEWHERE = /(^|; )your (\w+ )?(answers?|go|ok|okay|reply|decisions?|choices?|picks?|call|word|yes)\b.*\b(tab|session)\b/i;
    var ASKS = /\?(?![\w=&./?])/;
    var ENDS_WITH_QUESTION = /\?[\s*_)"'`\u201d]*$/;
    var NEAR_END = 600;
    var QUESTION_MARKER = /^[\s*_#>-]*\u2753|\?[\s*_)"'`\u201d(]*(i['\u2019]?d? recommend|i['\u2019]d (say|let|go|do|pick|keep|leave|wait)\b|recommended\b|my pick\b|\u27a1)/i;
    var NUMBERED = /^[\s*_]*\d+[.)]/;
    var LABELLED = /^[^.?!]*\b((for|from) you|still open|one (more )?question|your (pick|call|choice))\b/i;
    var ANSWERED = /\?[\s*_)]*(yes|no|not)\b/i;
    var IN_ANOTHER_TAB = /^[^?]*\bin (?!this\b)[^?:]*\btab\b|\banswer in (?!this\b)[^.?]*\btab\b/i;
    var ANNOUNCED = /(^|[.!?][*_)"'`\u201d]*\s+)(?:[^.?!]|\.(?=\S))*\b(?:I['\u2019]ll|will) (?:\w+ )?ask you\b(?:[^.?!]|\.(?=\S))*\?/gi;
    var ERRAND = /\bstill (with|on|for) you\b|\bwait(s|ing)? (for|on) you\b|\bopen on your side\b|\b(one|two|three|four|five|\d+) things? (still )?(for|from) you\b|\bneeds? your (go|ok|answer|decision)\b/i;
    function parseStatus(msg, declares = false) {
      const all = typeof msg === "string" ? msg.trimEnd() : "";
      const withoutTip = (t) => t.replace(TIP_BLOCK, "").trimEnd();
      for (const text of [all, withoutTip(all)]) {
        const at = text.lastIndexOf("\n") + 1;
        const m = STATUS_LINE.exec(text.slice(at));
        if (m && ONLY_CLOSING.test(m[2] || "")) return { status: "done", what: "", ...earlierQuestions(withoutTip(text.slice(0, at).trimEnd())) };
        if (m) return { status: m[1] ? "needs-you" : m[4] ? "done" : "waiting", what: m[2] || m[3] || "", ...earlierQuestions(withoutTip(text.slice(0, at).trimEnd())) };
      }
      return { status: "", what: "", ...declares ? earlierQuestions(withoutTip(all)) : { settled: "", canWait: "", body: withoutTip(all) } };
    }
    function inCode(lines2) {
      let block = "";
      return lines2.map((line) => {
        const fence = FENCE.exec(line);
        if (!block) {
          if (fence) block = fence[1];
          return !!fence;
        }
        if (fence && fence[1].startsWith(block) && !fence[2].trim()) block = "";
        return true;
      });
    }
    function earlierQuestions(text) {
      const said = { settled: "", canWait: "" };
      const all = text.split("\n");
      const code = inCode(all);
      const body = all.filter((line, i) => {
        const m = code[i] ? null : EARLIER_QUESTION.exec(line);
        if (!m) return true;
        const kind = /^s/i.test(m[1]) ? "settled" : "canWait";
        if (!NO_QUESTION.test(m[2])) said[kind] = said[kind] || m[2];
        return false;
      }).join("\n").trimEnd();
      return { ...said, body };
    }
    function withoutCode(body) {
      const all = body.split("\n");
      const code = inCode(all);
      return all.filter((_, i) => !code[i]).join("\n").trimEnd();
    }
    function lines(text) {
      return text.split("\n").map((l) => l.trim()).filter(Boolean);
    }
    function askedNearEnd(body) {
      const text = withoutCode(body);
      const start = text.lastIndexOf("\n", text.length - NEAR_END) + 1;
      return lines(text.slice(start)).reverse().find((l) => ENDS_WITH_QUESTION.test(unquoted(l)) || asksHim(unquoted(l))) || "";
    }
    function leftForHim(body, declared = false) {
      const text = withoutCode(body);
      const lastParagraph = text.split(/\n\s*\n/).pop();
      const here = (l) => !declared || !IN_ANOTHER_TAB.test(l) || /\bhere\b/i.test(l);
      const said = (l) => declared ? unquoted(l).replace(ANNOUNCED, "$1") : unquoted(l);
      return lines(lastParagraph).find((l) => ENDS_WITH_QUESTION.test(said(l)) && here(l)) || lines(text).find((l) => QUESTION_MARKER.test(said(l)) && here(l)) || lines(text).find((l) => declared ? asksHim(said(l)) && here(l) : ERRAND.test(l)) || "";
    }
    function asksHim(line) {
      return ASKS.test(line) && (NUMBERED.test(line) || LABELLED.test(line)) && !ANSWERED.test(line);
    }
    function unquoted(line) {
      return line.startsWith(">") ? "" : line.replace(/"[^"]*"|\u201c[^\u201d]*\u201d|`[^`]*`/g, '""');
    }
    function askedHere({ status, what, body }) {
      const left = leftForHim(body, !!status);
      return status === "waiting" && ASKED_ELSEWHERE.test(what) && !/\bhere\b/i.test(left) ? "" : left;
    }
    function questionPart(line, max) {
      const at = line.search(ASKS);
      if (at < max) return line;
      const before = [...line.slice(0, at).matchAll(/[.!][*_)"'`\u201d]*\s+/g)].pop();
      return before ? line.slice(before.index + before[0].length) : line;
    }
    module2.exports = { parseStatus, leftForHim, askedHere, askedNearEnd, questionPart, withoutCode, unquoted, ASKS, ASKED_ELSEWHERE };
  }
});

// lib/peer-status.js
var require_peer_status = __commonJS({
  "lib/peer-status.js"(exports2, module2) {
    var fs2 = require("fs");
    var os = require("os");
    var path2 = require("path");
    var { execFile, execFileSync } = require("child_process");
    var MAX_NAMES = 5;
    var NAME = /`([\w-]+)`|\b([A-Za-z][\w-]*\w)/g;
    var QUOTED = /"([^"]+)"|\u201c([^\u201d]+)\u201d/g;
    function alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e.code === "EPERM";
      }
    }
    function configDirs() {
      const home = os.homedir();
      let dirs = [];
      try {
        dirs = fs2.readdirSync(home).filter((n) => /^\.claude(-|$)/.test(n)).map((n) => path2.join(home, n));
      } catch (_) {
      }
      if (process.env.CLAUDE_CONFIG_DIR) dirs.push(process.env.CLAUDE_CONFIG_DIR);
      return dirs;
    }
    function openSessions() {
      const open = /* @__PURE__ */ new Map();
      for (const dir of configDirs()) {
        let files;
        try {
          files = fs2.readdirSync(path2.join(dir, "sessions"));
        } catch (_) {
          continue;
        }
        for (const f of files) {
          if (path2.extname(f) !== ".json") continue;
          try {
            const { pid, sessionId, name } = JSON.parse(fs2.readFileSync(path2.join(dir, "sessions", f), "utf8"));
            if (alive(pid)) open.set(sessionId || pid, { id: sessionId, name });
          } catch (_) {
          }
        }
      }
      return [...open.values()];
    }
    function stateRootInSettings() {
      for (const dir of configDirs()) {
        try {
          const { AGENT_CHAT_STATE_ROOT: root } = JSON.parse(fs2.readFileSync(path2.join(dir, "settings.json"), "utf8")).env;
          if (root) return root;
        } catch (_) {
        }
      }
      return "";
    }
    function chatPaths(windows = process.platform === "win32") {
      const home = os.homedir();
      const state = process.env.AGENT_CHAT_STATE_ROOT || stateRootInSettings() || path2.join(home, ".local", "state", "agent-chat");
      const program = windows ? path2.join(process.env.LOCALAPPDATA || path2.join(home, "AppData", "Local"), "agent-chat") : state;
      return { state, release: path2.join(program, "release-root") };
    }
    function chatCli(...args) {
      const { state, release } = chatPaths();
      if (!fs2.existsSync(path2.join(release, "current.json"))) return null;
      const { id } = JSON.parse(fs2.readFileSync(path2.join(release, "current.json"), "utf8")).current;
      return [
        process.execPath,
        [path2.join(release, "releases", id, "chat-cli.mjs"), ...args, "--json"],
        { timeout: 3e3, windowsHide: true, encoding: "utf8", env: { ...process.env, AGENT_CHAT_STATE_ROOT: state, ELECTRON_RUN_AS_NODE: "1" } }
      ];
    }
    async function ask(name) {
      const cli = chatCli("owner", name);
      if (!cli) return fs2.existsSync(chatPaths().state) ? "" : "[]";
      return new Promise((resolve) => execFile(...cli, (err, stdout) => resolve(err ? "" : stdout)));
    }
    function chatNameOf2(sessionId) {
      try {
        const cli = chatCli("unread", "--session", sessionId);
        const [room] = cli ? JSON.parse(execFileSync(...cli)).joined : [];
        return room ? { name: room.name, project: room.project } : null;
      } catch (_) {
        return null;
      }
    }
    async function holders(name, run) {
      try {
        const rows = JSON.parse(await run(name));
        return Array.isArray(rows) ? rows.filter(Boolean) : null;
      } catch (_) {
        return null;
      }
    }
    async function peerGone(name, run = ask) {
      const rows = await holders(name, run) || [];
      return rows.length > 0 && rows.every((r) => r.status === "closed");
    }
    async function allGone(names, run = ask) {
      for (const name of new Set(names)) if (!await peerGone(name, run)) return false;
      return true;
    }
    async function openPeersIn(text, run = ask) {
      const names = /* @__PURE__ */ new Set();
      for (const [, quoted, word] of String(text || "").matchAll(NAME)) {
        if (quoted || /[A-Z\d-]/.test(word)) names.add(quoted || word);
      }
      const quotes = [...String(text || "").matchAll(QUOTED)].map((m) => (m[1] || m[2]).trim().toLowerCase());
      const open = quotes.length > 0 ? [...new Set(openSessions().map((s) => s.name).filter(Boolean))].filter((t) => quotes.includes(t.trim().toLowerCase())) : [];
      let answered = true;
      for (const name of [...names].slice(0, MAX_NAMES)) {
        const rows = await holders(name, run);
        if (!rows) answered = false;
        else if (rows.some((r) => r.status !== "closed")) open.push(name);
      }
      return { open, answered };
    }
    module2.exports = { allGone, chatPaths, chatNameOf: chatNameOf2, openPeersIn, openSessions, alive };
  }
});

// lib/same-question.js
var require_same_question = __commonJS({
  "lib/same-question.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getAttentionDir, readAttentionState: readAttentionState2 } = require_attention_state();
    var { ASKS, withoutCode, unquoted } = require_declared_status();
    var { openSessions } = require_peer_status();
    var MAX_PARTS = 20;
    var MAX_PART = 300;
    var MIN_WORD = 3;
    var COMMON = `the and for you your yours that this with are was but not can may have has had its one two three all any more than
  then them they there here when what which who how why does did done will would should could shall let lets also only into onto
  over under after before again still now first next each other another same these those both between about just like make made
  take takes use used using get got give keep know think see look looks way new old too very much many some such own per out off
  yes rec recommend recommended recommendation pick say said tell want need needs answer question reply open closed close wait
  waiting ready finished finish start started build built change changed right wrong good fine okay commit committed push pushed
  pull request merge merged review reviewed branch branches main dev worktree repo github private install installed publish
  published release released version test tests tested check checks checked run runs session tab file files folder local copy
  delete remove clean send sent message anything else everything something nothing without because once until while today tomorrow
  later note page list part number small word step whether since from backup exists machine deployed`;
    function stem(word) {
      return word.length > 4 ? word.replace(/(ings?|ed|es|s)$/, "") : word.replace(/s$/, "");
    }
    var COMMON_STEMS = new Set(COMMON.split(/\s+/).map(stem));
    function subject(text) {
      const words = text.replace(/`[^`]*`/g, (name) => name.replace(/[^\p{L}\p{N}#]+/gu, "")).toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}#]+/gu) || [];
      return new Set(words.filter((w) => w.length >= MIN_WORD || /\d\d/.test(w) || /\d[a-z]|[a-z]\d/.test(w)).map(stem).filter((w) => !COMMON_STEMS.has(w)));
    }
    function questionsIn(body) {
      const blocks = [];
      let gap = true;
      for (const raw of withoutCode(body).split("\n")) {
        const line = raw.trim();
        if (!line || /^(-{3,}|\|)/.test(line)) {
          gap = true;
          continue;
        }
        if (/^[\s*_]*(\d+[.)]|Q\d+|❓)|^#|^\*\*/.test(line) || gap && !/^[-*•] /.test(line) || blocks.length === 0) blocks.push(line);
        else blocks[blocks.length - 1] += ` ${line}`;
        gap = false;
      }
      return blocks.map((t) => t.replace(/https?:\/\/\S+|(^|\s)\/[\w.-]+\/\S+/g, " ").trim()).filter((t) => ASKS.test(unquoted(t))).map((t) => t.replace(/^[\s*_❓]*(\d+[.)]|Q\d+[.:]?)?[\s*_]*/, "").slice(0, MAX_PART)).slice(0, MAX_PARTS);
    }
    function match(mine, theirs) {
      let best = null;
      for (const a of mine) {
        const A = subject(a);
        for (const b of theirs) {
          const B = subject(b);
          const shared = [...A].filter((w) => B.has(w)).length;
          const score = shared / Math.min(A.size, B.size) || 0;
          if (!(shared >= 5 && score >= 0.6) && !(shared >= 7 && score >= 0.45)) continue;
          if (shared / (A.size + B.size - shared) < 0.25) continue;
          if (!best || score > best.score) best = { mine: a, question: b, score };
        }
      }
      return best;
    }
    function parts(state) {
      return state && state.declares && Array.isArray(state.asks) ? state.asks.flatMap((q) => q && Array.isArray(q.parts) ? q.parts : []) : [];
    }
    function sameQuestionElsewhere2(sessionId, was, sessions = openSessions) {
      const mine = parts(was);
      if (mine.length === 0 || fs2.existsSync(path2.join(getAttentionDir(), "same-question-off"))) return null;
      let best = null;
      for (const { id, name } of sessions()) {
        if (id === sessionId) continue;
        const found = match(mine, parts(readAttentionState2(id)));
        if (found && (!best || found.score > best.score)) best = { ...found, id, title: name || "" };
      }
      return best;
    }
    function sharedNote2({ title, question }, chat) {
      const how = chat ? `agent-chat, to \`${chat.name}\` in project \`${chat.project}\`` : `SendMessage, to "${title}"`;
      return `The tab "${title}" is waiting for the user with what looks like a question they just answered here: "${question.replace(/\*+/g, "").slice(0, 160).trim()}". If their message answers that one too, send that tab one direct message with their exact words (${how}), never a broadcast. It is information for that tab, not an approval to commit, push, merge or delete. If it is a different question, do nothing and don't mention this.`;
    }
    module2.exports = { questionsIn, match, sameQuestionElsewhere: sameQuestionElsewhere2, sharedNote: sharedNote2 };
  }
});

// lib/stop-classifier.js
var require_stop_classifier = __commonJS({
  "lib/stop-classifier.js"(exports2, module2) {
    var { parseStatus, leftForHim, askedHere, askedNearEnd, questionPart, ASKS, ASKED_ELSEWHERE } = require_declared_status();
    var { questionsIn } = require_same_question();
    var MAX_DETAIL = 120;
    var MAX_ASKS = 20;
    var AGENT_CHAT_POST = "mcp__agent-chat__post";
    var AGENT_CHAT_INBOX = "mcp__agent-chat__inbox";
    function cap(s) {
      const t = String(s || "").trim().replace(/\s+/g, " ");
      return t.length > MAX_DETAIL ? t.slice(0, MAX_DETAIL - 1) + "\u2026" : t;
    }
    function firstLine(s) {
      if (typeof s !== "string") return "";
      const line = s.split("\n").find((l) => l.trim() !== "");
      return cap(line || "");
    }
    function textOf(content) {
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      return content.map((b) => b && typeof b.text === "string" ? b.text : "").join(" ");
    }
    function isStop(e) {
      return !!e && e.type === "system" && e.subtype === "stop_hook_summary";
    }
    function lastReply(entries) {
      const asked = /* @__PURE__ */ new Set();
      let at = -1;
      entries.forEach((e, i) => {
        if (entryOrigin(e) === "human") {
          at = i;
          return;
        }
        if (!e || e.isSidechain) return;
        const content = e.message && e.message.content;
        if (!Array.isArray(content)) return;
        for (const b of content) {
          if (!b) continue;
          if (e.type === "assistant" && b.type === "tool_use" && b.name === "AskUserQuestion") asked.add(b.id);
          if (e.type === "user" && b.type === "tool_result" && asked.has(b.tool_use_id) && !b.is_error) at = i;
        }
      });
      return at;
    }
    function assistantText(e) {
      if (!e || e.type !== "assistant" || e.isSidechain || !e.message) return "";
      const content = e.message.content;
      const t = typeof content === "string" ? content : textOf(Array.isArray(content) ? content.filter((b) => b && b.type === "text") : []);
      return t.trim() ? t : "";
    }
    function textsSoFar(entries) {
      const start = Math.max(0, lastReply(entries));
      const marked = entries.some(isStop);
      const out = [];
      let last = null;
      const flush = (more) => {
        if (last) out.push({ ...last, ...more });
        last = null;
      };
      for (let i = start; i < entries.length; i++) {
        const e = entries[i];
        const origin = entryOrigin(e);
        if (marked ? isStop(e) : origin && origin !== "human") {
          flush({ at: Date.parse(e.timestamp), midTurn: false });
          continue;
        }
        const text = assistantText(e);
        if (!text) continue;
        flush();
        const written = Date.parse(e.timestamp);
        last = { text, written, at: written, midTurn: true };
      }
      flush();
      return out;
    }
    function entryOrigin(entry) {
      if (!entry || typeof entry !== "object") return null;
      if (entry.type === "attachment") {
        const a = entry.attachment;
        if (!a || a.type !== "queued_command") return null;
        return a.origin && typeof a.origin.kind === "string" ? a.origin.kind : null;
      }
      if (entry.type !== "user" || entry.isSidechain) return null;
      const content = entry.message && entry.message.content;
      if (Array.isArray(content) && content.some((b) => b && b.type === "tool_result")) return null;
      if (entry.origin && typeof entry.origin.kind === "string") return entry.origin.kind;
      if (entry.isMeta || entry.isCompactSummary) return null;
      const text = textOf(content).trim();
      if (!text || text.startsWith("<")) return null;
      return "human";
    }
    function resultText(b) {
      return typeof b.content === "string" ? b.content : textOf(b.content);
    }
    function pendingMail(entries, carried = []) {
      let open = carried.filter((m) => m && typeof m.to === "string" && m.to);
      const inboxCalls = /* @__PURE__ */ new Set();
      let unread = false;
      for (const e of entries) {
        if (!e || e.isSidechain) continue;
        if (entryOrigin(e) === "peer") {
          const name = e.origin && e.origin.name;
          if (name) open = open.filter((m) => !sameName(m.to, name));
          else unread = true;
        }
        const content = e.message && e.message.content;
        if (!Array.isArray(content)) continue;
        for (const b of content) {
          if (!b) continue;
          if (e.type === "assistant" && b.type === "tool_use") {
            const input = b.input || {};
            if (b.name === AGENT_CHAT_INBOX) inboxCalls.add(b.id);
            if (b.name === AGENT_CHAT_POST && typeof input.to === "string" && input.to && input.fyi !== true) {
              if (unread) {
                open = [];
                unread = false;
              }
              open = [...open.filter((m) => m.id !== b.id), { id: b.id, to: input.to }];
            }
          } else if (e.type === "user" && b.type === "tool_result") {
            if (b.is_error) {
              open = open.filter((m) => m.id !== b.tool_use_id);
              continue;
            }
            const text = resultText(b);
            const sent = open.find((m) => m.id === b.tool_use_id);
            if (sent) {
              const id = /"message_id"\s*:\s*"([^"]+)"/.exec(text);
              if (id) sent.message = id[1];
            } else if (inboxCalls.has(b.tool_use_id)) {
              let mail;
              try {
                mail = JSON.parse(text);
              } catch (_) {
                mail = null;
              }
              if (!Array.isArray(mail)) continue;
              unread = false;
              for (const got of mail) {
                if (!got) continue;
                open = open.filter((m) => !sameName(m.to, got.from) && !(m.message && m.message === got.reply_to));
              }
            }
          }
        }
      }
      return unread ? [] : open;
    }
    function sameName(a, b) {
      return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
    }
    function shown(line) {
      return cap(questionPart(line, MAX_DETAIL));
    }
    function askIn(reply) {
      return reply.status === "needs-you" ? reply.what || askOf(reply.body) : askedHere(reply);
    }
    function question(text, parts) {
      return { text, holds: true, ...Array.isArray(parts) && parts.length > 0 && { parts } };
    }
    function savedAsks(s) {
      if (!s) return [];
      if (Array.isArray(s.asks)) return s.asks.filter((q) => q && typeof q.text === "string").map((q) => question(q.text, q.parts));
      return s.openAsk || s.ask ? [question(s.ask || s.detail || "")] : [];
    }
    function afterReply(asks, reply, left, midTurn = false) {
      let open = reply.settled ? [] : asks;
      if (reply.canWait && open.length === 0 && !(midTurn && asks.length === 0)) open = [question(shown(reply.canWait))];
      if (!left) return open;
      const text = shown(left);
      return [...open.filter((q) => q.text !== text), question(text, reply.status === "needs-you" ? questionsIn(reply.body) : [])];
    }
    function carriedAsks(msg, entries, { openAsk, declares, handedOff = 0, ...saved }) {
      const outOfReach = lastReply(entries) < 0 && !(entries.length > 0 && handedOff > Date.parse(entries[0].timestamp));
      let asks = outOfReach ? savedAsks({ openAsk, ...saved }) : [];
      for (const { text, at, midTurn } of textsSoFar(entries)) {
        if (text === msg) continue;
        if (handedOff > at) continue;
        const reply = parseStatus(text, declares);
        const left = midTurn ? "" : !reply.status && openAsk ? askOf(reply.body) : askIn(reply);
        asks = afterReply(asks, reply, left, midTurn);
      }
      return asks;
    }
    function asksNow2(state, entries) {
      let asks = savedAsks(state);
      for (const { text, written, midTurn } of textsSoFar(entries)) {
        if (!(written >= Date.parse(state.updatedAt))) continue;
        const reply = parseStatus(text, true);
        const working = midTurn && !reply.status;
        asks = afterReply(asks, reply, working ? "" : reply.status ? askIn(reply) : askOf(reply.body), working);
      }
      return asks;
    }
    function askOf(body) {
      return leftForHim(body, true) || body.split("\n").reverse().find((l) => ASKS.test(l)) || leftForHim(body) || firstLine(body) || "needs you";
    }
    function runningShells(payload, before) {
      const was = Array.isArray(before) ? before : [];
      const tasks = payload && Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
      return tasks.filter((t) => t && t.type === "shell" && t.id).map(({ id }) => ({ id, old: was.some((s) => s && s.id === id && s.old) }));
    }
    function classifyStop(payload, entries, opts = {}) {
      const p = payload && typeof payload === "object" ? payload : {};
      const msg = typeof p.last_assistant_message === "string" ? p.last_assistant_message : "";
      const turn = Array.isArray(entries) ? entries.filter((e) => e && typeof e === "object") : [];
      const reply = parseStatus(msg, opts.declares);
      const { status, what, body } = reply;
      const declares = !!(opts.declares || status);
      const result = (state, reason, detail, more) => ({ state, reason, detail: cap(detail), ...declares && { declares }, ...more });
      const old = new Set(declares ? [] : (opts.shells || []).filter((s) => s.old).map((s) => s.id));
      const tasks = (Array.isArray(p.background_tasks) ? p.background_tasks : []).filter((t) => !(t && old.has(t.id)));
      const crons = Array.isArray(p.session_crons) ? p.session_crons : [];
      const mail = opts.mail || pendingMail(turn);
      const before = carriedAsks(msg, turn, { ...opts, declares });
      const own = askIn(reply) || (declares ? "" : askedNearEnd(body));
      const asks = afterReply(before, reply, own);
      const quiet = !declares && !own && tasks.length + crons.length + mail.length > 0;
      const needsHim = (reason, text, open) => result("needs-you", reason, text, { openAsk: true, ask: text, asks: open.slice(-MAX_ASKS), ...quiet && { quiet } });
      if (asks.length > 0) {
        const { text } = asks[asks.length - 1];
        const older = reply.settled ? [] : before;
        const overruled = status !== "needs-you" && status && !older.some((q) => q.text === text);
        return needsHim(overruled ? "raised" : status || older.length > 0 ? "stop" : "undeclared", text, asks);
      }
      if (!status && declares) return needsHim("undeclared", firstLine(body), [question(firstLine(body))]);
      const waiting = (reason, detail, more) => result("waiting", reason, detail, more);
      if (tasks.length > 0 || crons.length > 0) {
        const first = tasks.find((t) => t && t.description) || crons.find((c) => c && (c.prompt || c.description));
        return waiting("background", what || (first ? first.description || first.prompt : ""));
      }
      if (status === "done") return result("done", "declared", firstLine(body));
      if (mail.length > 0) return waiting("peer", what || `reply from ${mail[mail.length - 1].to}`);
      if (status === "waiting") return waiting("said", what, ASKED_ELSEWHERE.test(what) && { elsewhere: true });
      return result("needs-you", "undeclared", firstLine(body));
    }
    module2.exports = { classifyStop, runningShells, savedAsks, asksNow: asksNow2, pendingMail, entryOrigin, assistantText, MAX_DETAIL };
  }
});

// lib/transcript-turn.js
var require_transcript_turn = __commonJS({
  "lib/transcript-turn.js"(exports2, module2) {
    var fs2 = require("fs");
    var { entryOrigin } = require_stop_classifier();
    var DEFAULT_CHUNK = 256 * 1024;
    var DEFAULT_MAX = 8 * 1024 * 1024;
    function parseLines(text, dropFirst) {
      const lines = text.split("\n");
      if (dropFirst) lines.shift();
      const out = [];
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          out.push(JSON.parse(l));
        } catch (_) {
        }
      }
      return out;
    }
    function readTurnEntries2(transcriptPath, { chunkBytes = DEFAULT_CHUNK, maxBytes = DEFAULT_MAX, since, answered = false } = {}) {
      let fd;
      try {
        fd = fs2.openSync(transcriptPath, "r");
        const size = fs2.fstatSync(fd).size;
        let window = Math.min(chunkBytes, size);
        for (; ; ) {
          const buf = Buffer.alloc(window);
          fs2.readSync(fd, buf, 0, window, size - window);
          const entries = parseLines(buf.toString("utf8"), window < size);
          if (answered) entries.length = entries.findLastIndex((e) => e && !e.isSidechain && (e.type === "assistant" || e.type === "system")) + 1;
          for (let i = entries.length - 1; i >= 0; i--) {
            if (entryOrigin(entries[i]) === "human") return entries.slice(i);
          }
          const oldest = entries.find((e) => e && e.timestamp);
          if (window >= size || window >= maxBytes || oldest && Date.parse(oldest.timestamp) <= since) return entries;
          window = Math.min(window * 2, size, maxBytes);
        }
      } catch (_) {
        return [];
      } finally {
        if (fd !== void 0) try {
          fs2.closeSync(fd);
        } catch (_) {
        }
      }
    }
    module2.exports = { readTurnEntries: readTurnEntries2 };
  }
});

// lib/handoff.js
var require_handoff = __commonJS({
  "lib/handoff.js"(exports2, module2) {
    var fs2 = require("fs");
    var os = require("os");
    var path2 = require("path");
    function handedOffAt(sessionId) {
      if (typeof sessionId !== "string" || sessionId.length < 8) return 0;
      const dir = path2.join(os.homedir(), ".claude-shared", "state", "handoffs", "acks");
      let at = 0;
      try {
        for (const name of fs2.readdirSync(dir)) {
          if (name.endsWith(`-${sessionId.slice(0, 8)}.json`)) at = Math.max(at, fs2.statSync(path2.join(dir, name)).mtimeMs);
        }
      } catch (_) {
      }
      return at;
    }
    module2.exports = { handedOffAt };
  }
});

// lib/mark-case.js
var require_mark_case = __commonJS({
  "lib/mark-case.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getAttentionDir, readAttentionState: readAttentionState2 } = require_attention_state();
    var { classifyStop, assistantText, entryOrigin } = require_stop_classifier();
    var { readTurnEntries: readTurnEntries2 } = require_transcript_turn();
    var { openSessions } = require_peer_status();
    var { handedOffAt } = require_handoff();
    var NAMED = /["'\u201c\u2018]?\bneeds? (you|me)\b|\b(the|an?|have|had|this|leave|left|shows?) ["']?(!|x|\u26a0)["']?(?= |\?|$)|(^|\s)["']?(!|x|\u26a0)["']? (icon|mark|sign)\b|\b(tab|needs[- ]you) (icon|mark|sign|alert)\b|\bwrong mark\b|\btab (is )?(both |still )?done\b/gi;
    var DOUBTED = /\bwhy\b|\bstill\b|\bwrong(ly)?\b|\bshould(n.?t| not)\b|\bagain\b|\bmarked\b|\binstead\b|\bsays\b|\bmiss\b|\bfix (this|it)\b|\bdid we\b/gi;
    var NEAR = 120;
    var MAX_SAID = 2500;
    var START = 200;
    var FROM_REPLY = /* @__PURE__ */ new Set(["stop", "raised", "undeclared", "declared", "background", "peer", "said"]);
    function getCasesDir() {
      return path2.join(getAttentionDir(), "cases");
    }
    function isComplaint2(text) {
      if (typeof text !== "string") return false;
      if (text.length > MAX_SAID) return isComplaint2(text.slice(0, START));
      const doubts = [...text.matchAll(DOUBTED)].map((m) => m.index);
      return [...text.matchAll(NAMED)].some((m) => doubts.some((at) => Math.abs(at - m.index) <= NEAR));
    }
    function slim(entries) {
      const asked = /* @__PURE__ */ new Set();
      const block = (b) => {
        if (!b) return null;
        if (b.type === "text") return { type: "text", text: b.text };
        if (b.type === "tool_use" && b.name === "AskUserQuestion") {
          asked.add(b.id);
          return { type: b.type, id: b.id, name: b.name };
        }
        if (b.type === "tool_result") return { type: b.type, tool_use_id: asked.has(b.tool_use_id) ? b.tool_use_id : "", is_error: b.is_error };
        return null;
      };
      return entries.filter((e) => e && !e.isSidechain && ["assistant", "user", "system", "attachment"].includes(e.type)).map((e) => {
        const { type, subtype, timestamp, isMeta, isCompactSummary, origin, attachment, message } = e;
        const content = message && message.content;
        return {
          type,
          subtype,
          timestamp,
          isMeta,
          isCompactSummary,
          origin,
          attachment: attachment && { type: attachment.type, origin: attachment.origin },
          message: message && { content: Array.isArray(content) ? content.map(block).filter(Boolean) : content }
        };
      }).filter((e) => entryOrigin(e) || e.type === "system" && e.subtype === "stop_hook_summary" || e.message && e.message.content && e.message.content.length > 0);
    }
    function otherTabs(sessionId, sessions) {
      return sessions().filter((s) => s.id && s.id !== sessionId).map(({ id, name }) => {
        const s = readAttentionState2(id);
        return s && { id, title: name || "", state: s.state, reason: s.reason, detail: s.detail };
      }).filter(Boolean);
    }
    function saveCase2({ sessionId, said, was, title, cwd, transcriptPath, now = Date.now() }, sessions = openSessions) {
      const entries = slim(transcriptPath ? readTurnEntries2(transcriptPath, { answered: true }) : []);
      const reply = entries.map(assistantText).filter(Boolean).pop() || "";
      const ts = new Date(now).toISOString();
      const file = path2.join(getCasesDir(), `${ts.replace(/[:.]/g, "-")}-${sessionId.slice(0, 8)}.json`);
      fs2.mkdirSync(getCasesDir(), { recursive: true });
      fs2.writeFileSync(file, JSON.stringify({
        v: 1,
        ts,
        sessionId,
        title,
        project: cwd || "",
        said,
        want: null,
        mark: was,
        reply,
        handedOff: handedOffAt(sessionId),
        tabs: otherTabs(sessionId, sessions),
        entries
      }, null, 1), { mode: 384 });
      return file;
    }
    function readCases(dir = getCasesDir()) {
      let names = [];
      try {
        names = fs2.readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
      } catch (_) {
      }
      return names.map((n) => {
        try {
          return { ...JSON.parse(fs2.readFileSync(path2.join(dir, n), "utf8")), file: path2.join(dir, n) };
        } catch (_) {
          return null;
        }
      }).filter(Boolean);
    }
    function replayCase({ mark, reply, entries, handedOff, want }) {
      if (!mark || !FROM_REPLY.has(mark.reason)) return { now: null, result: "by hand" };
      const tasks = mark.reason === "background" ? [{ description: mark.detail }] : [];
      const { state } = classifyStop(
        { last_assistant_message: reply, background_tasks: tasks, session_crons: [] },
        entries,
        { mail: mark.mail || [], shells: mark.shells, declares: !!mark.declares, openAsk: !!mark.openAsk, asks: mark.asks, handedOff }
      );
      return { now: state, result: !want ? "open" : state === want ? "right" : "wrong" };
    }
    module2.exports = { getCasesDir, isComplaint: isComplaint2, saveCase: saveCase2, readCases, replayCase, slim };
  }
});

// hook-user-prompt.js
var fs = require("fs");
var path = require("path");
var { getStateDir } = require_state_paths();
var { advanceOnPrompt } = require_stage_dedup();
var { readAttentionState, writeAttentionState } = require_attention_state();
var { logTransition, logSameQuestion, sessionTitle } = require_attention_log();
var { shouldSkipForHost } = require_host_optout();
var { asksNow } = require_stop_classifier();
var { readTurnEntries } = require_transcript_turn();
var { sameQuestionElsewhere, sharedNote } = require_same_question();
var { chatNameOf } = require_peer_status();
var { isComplaint, saveCase } = require_mark_case();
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
  const was = readAttentionState(sessionId);
  const asks = !fromHim && was && was.declares ? asksNow(was, transcriptPath ? readTurnEntries(transcriptPath, { since: Date.parse(was.updatedAt) }) : []) : null;
  const open = (asks || []).map((q) => q.text);
  const told = was && was.told || [];
  const remind = open.some((q) => !told.includes(q));
  const res = writeAttentionState(sessionId, {
    ...next,
    openAsk: fromHim ? false : asks ? open.length > 0 : void 0,
    ask: fromHim ? "" : asks ? open[open.length - 1] || "" : void 0,
    asks: fromHim ? [] : asks || void 0,
    told: fromHim ? [] : asks ? open : void 0,
    // What runs now is older than this prompt (lib/stop-classifier.js).
    shells: fromHim && was && Array.isArray(was.shells) ? was.shells.map((s) => ({ ...s, old: true })) : void 0,
    cwd,
    configDir: process.env.CLAUDE_CONFIG_DIR || void 0,
    transcriptPath
  }, { now: startedAt });
  if (res.written) {
    logTransition({ sessionId, previous: res.previous, next, event: "UserPromptSubmit", him: fromHim, cwd, transcriptPath, now: startedAt });
  }
  const complains = fromHim && was && was.declares && isComplaint(input.prompt);
  if (complains) {
    try {
      saveCase({ sessionId, said: input.prompt, was, title: sessionTitle(transcriptPath), cwd, transcriptPath, now: startedAt });
    } catch (_) {
    }
  }
  const tell = (additionalContext) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } }));
  const found = fromHim && !complains ? sameQuestionElsewhere(sessionId, was) : null;
  if (found) {
    logSameQuestion({ sessionId, transcriptPath, cwd, found, now: startedAt });
    tell(sharedNote(found, chatNameOf(found.id)));
  }
  if (remind) {
    const additionalContext = `This tab is marked "needs you", because the user hasn't answered: ${open.slice(-5).map((q) => `"${q || "your earlier question"}"`).join(", ")}${open.length > 5 ? ` and ${open.length - 5} older` : ""}. The mark stays until they do, also while you go on without the answer. If it was answered somewhere else, was put off for later, or no longer matters, write "Settled: <the question>" on a line of its own as soon as you know, before you go on with the work. Once is enough.` + (open.length > 1 ? ' The line counts for all of them. If one of them is still open, keep the line for the end of your turn, ask that one again there, and end with "Status: needs you: <what>".' : "");
    tell(additionalContext);
  }
})();
