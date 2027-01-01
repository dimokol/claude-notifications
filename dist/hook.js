#!/usr/bin/env node
var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};

// lib/signals.js
var require_signals = __commonJS({
  "lib/signals.js"(exports2, module2) {
    var fs2 = require("fs");
    var SIGNAL_VERSION = 2;
    var STALE_THRESHOLD_MS = 3e4;
    var CLAIM_STALE_MS = 5e3;
    var CLAIM_CROSS_STAGE_STEAL_MS = 2e3;
    var EVENT_PRIORITY = { completed: 1, waiting: 2 };
    function eventPriority2(event) {
      return EVENT_PRIORITY[event] || 0;
    }
    function normalizeEvent(event) {
      if (event === "completed") return "completed";
      if (event === "stop") return "completed";
      return "waiting";
    }
    function claimHandled2(handledPath, opts = {}) {
      if (typeof opts === "number") opts = { staleMs: opts };
      const staleMs = opts.staleMs != null ? opts.staleMs : CLAIM_STALE_MS;
      const crossTagStealMs = opts.crossTagStealMs != null ? opts.crossTagStealMs : CLAIM_CROSS_STAGE_STEAL_MS;
      const tag = typeof opts.tag === "string" ? opts.tag : "";
      const markerContent = () => `${Date.now()}:${tag}`;
      try {
        fs2.writeFileSync(handledPath, markerContent(), { flag: "wx" });
        return true;
      } catch (err) {
        if (err.code !== "EEXIST") return false;
      }
      let stat;
      try {
        stat = fs2.statSync(handledPath);
      } catch (_) {
        try {
          fs2.writeFileSync(handledPath, markerContent(), { flag: "wx" });
          return true;
        } catch (_2) {
          return false;
        }
      }
      let effectiveStaleMs = staleMs;
      if (tag) {
        let markerTag = "";
        try {
          const raw = fs2.readFileSync(handledPath, "utf8");
          const sep = raw.indexOf(":");
          if (sep !== -1) markerTag = raw.slice(sep + 1);
        } catch (_) {
        }
        if (markerTag && markerTag !== tag) effectiveStaleMs = crossTagStealMs;
      }
      if (Date.now() - stat.mtimeMs <= effectiveStaleMs) return false;
      try {
        fs2.unlinkSync(handledPath);
      } catch (_) {
        return false;
      }
      try {
        fs2.writeFileSync(handledPath, markerContent(), { flag: "wx" });
        return true;
      } catch (_) {
        return false;
      }
    }
    function parseSignal(content) {
      const trimmed = content.trim();
      if (!trimmed) return null;
      if (trimmed.startsWith("{")) {
        try {
          const data = JSON.parse(trimmed);
          if (data.version === 2) {
            if (data.timestamp && Date.now() - data.timestamp > STALE_THRESHOLD_MS) {
              return null;
            }
            return {
              version: 2,
              event: normalizeEvent(data.event || "notification"),
              hookEventName: typeof data.hookEventName === "string" ? data.hookEventName : "",
              hookMessage: typeof data.hookMessage === "string" ? data.hookMessage : "",
              question: typeof data.question === "string" ? data.question : "",
              customName: typeof data.customName === "string" ? data.customName : "",
              sessionId: typeof data.sessionId === "string" ? data.sessionId : "",
              stageId: Number.isInteger(data.stageId) && data.stageId > 0 ? data.stageId : 0,
              project: data.project || "Unknown",
              projectDir: data.projectDir || "",
              workspaceRoot: typeof data.workspaceRoot === "string" ? data.workspaceRoot : "",
              pids: Array.isArray(data.pids) ? data.pids : [],
              pidNames: data.pidNames && typeof data.pidNames === "object" ? data.pidNames : {},
              shellPid: Number.isInteger(data.shellPid) && data.shellPid > 0 ? data.shellPid : 0,
              pidChainSource: typeof data.pidChainSource === "string" ? data.pidChainSource : "",
              state: data.state === "fired" ? "fired" : "pending",
              aiTitle: typeof data.aiTitle === "string" ? data.aiTitle : "",
              timestamp: data.timestamp || Date.now()
            };
          }
        } catch (_) {
        }
      }
      const lines = trimmed.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== "");
      if (lines.length === 0 || !lines.every((s) => /^\d+$/.test(s))) return null;
      const pids = lines.map((s) => parseInt(s, 10)).filter((n) => !isNaN(n) && n > 0);
      return {
        version: 1,
        event: "waiting",
        hookEventName: "",
        hookMessage: "",
        question: "",
        customName: "",
        sessionId: "",
        stageId: 0,
        project: "Claude Code",
        projectDir: "",
        workspaceRoot: "",
        pids,
        pidNames: {},
        shellPid: 0,
        pidChainSource: "",
        state: "pending",
        aiTitle: "",
        timestamp: Date.now()
      };
    }
    module2.exports = {
      SIGNAL_VERSION,
      STALE_THRESHOLD_MS,
      CLAIM_STALE_MS,
      CLAIM_CROSS_STAGE_STEAL_MS,
      claimHandled: claimHandled2,
      eventPriority: eventPriority2,
      normalizeEvent,
      parseSignal
    };
  }
});

// lib/sounds.js
var require_sounds = __commonJS({
  "lib/sounds.js"(exports2, module2) {
    var { execFile: execFile2 } = require("child_process");
    var fs2 = require("fs");
    var path2 = require("path");
    var WIN_SOUND_EXIT2 = "[System.Diagnostics.Process]::GetCurrentProcess().Kill()";
    var SOUNDS_DIR = path2.join(__dirname, "..", "sounds");
    function playSound(soundName, volume = 0.5) {
      const soundFile = path2.join(SOUNDS_DIR, `${soundName}.wav`);
      playSoundFile(soundFile, volume * 100);
    }
    function playSoundFile(filePath, volume = 50) {
      if (!filePath || !fs2.existsSync(filePath)) return;
      const v = clamp(volume, 0, 100);
      if (v === 0) return;
      try {
        if (process.platform === "darwin") {
          const macVol = (v / 100).toFixed(3);
          execFile2("afplay", ["-v", macVol, filePath], handleError);
        } else if (process.platform === "win32") {
          const esc = filePath.replace(/'/g, "''");
          const vol = (v / 100).toFixed(3);
          const psCmd = `
        try {
          Add-Type -AssemblyName PresentationCore -ErrorAction Stop
          $p = New-Object System.Windows.Media.MediaPlayer
          $p.Open([System.Uri]::new('${esc}', [System.UriKind]::Absolute))
          $p.Volume = ${vol}
          $deadline = (Get-Date).AddSeconds(3)
          while (-not $p.NaturalDuration.HasTimeSpan -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 20 }
          if ($p.NaturalDuration.HasTimeSpan) { $ms = [int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + 150 } else { $ms = 1500 }
          $p.Play()
          Start-Sleep -Milliseconds $ms
          $p.Close()
        } catch {
          try { (New-Object System.Media.SoundPlayer '${esc}').PlaySync() } catch {}
        }
        ${WIN_SOUND_EXIT2}`.trim();
          execFile2("powershell", ["-NoProfile", "-Command", psCmd], { windowsHide: true }, handleError);
        } else {
          const paVol = String(Math.round(v / 100 * 65536));
          execFile2("paplay", ["--volume", paVol, filePath], (err) => {
            if (err) execFile2("aplay", [filePath], handleError);
          });
        }
      } catch (_) {
      }
    }
    function clamp(n, min, max) {
      const x = Number(n);
      if (!Number.isFinite(x)) return min;
      return Math.max(min, Math.min(max, x));
    }
    function discoverSystemSounds() {
      const sounds = [];
      try {
        if (process.platform === "darwin") {
          const dir = "/System/Library/Sounds";
          if (fs2.existsSync(dir)) {
            for (const file of fs2.readdirSync(dir)) {
              if (file.endsWith(".aiff")) {
                sounds.push({ label: path2.basename(file, ".aiff"), path: path2.join(dir, file) });
              }
            }
          }
        } else if (process.platform === "win32") {
          const dir = path2.join(process.env.WINDIR || "C:\\Windows", "Media");
          if (fs2.existsSync(dir)) {
            for (const file of fs2.readdirSync(dir)) {
              if (file.endsWith(".wav")) {
                sounds.push({ label: path2.basename(file, ".wav"), path: path2.join(dir, file) });
              }
            }
          }
        } else {
          for (const dir of ["/usr/share/sounds/freedesktop/stereo", "/usr/share/sounds"]) {
            if (fs2.existsSync(dir)) {
              for (const file of fs2.readdirSync(dir)) {
                if (file.match(/\.(wav|ogg|oga)$/)) {
                  sounds.push({ label: path2.basename(file, path2.extname(file)), path: path2.join(dir, file) });
                }
              }
            }
          }
        }
      } catch (_) {
      }
      return sounds;
    }
    function resolveSoundPath(setting, customPath, extensionPath) {
      if (!setting || setting === "none") return null;
      if (setting === "custom") return customPath || null;
      if (setting.startsWith("bundled:")) {
        const name = setting.replace("bundled:", "");
        return path2.join(extensionPath, "sounds", `${name}.wav`);
      }
      if (setting.startsWith("system:")) {
        const name = setting.replace("system:", "");
        const systemSounds = discoverSystemSounds();
        const match = systemSounds.find((s) => s.label === name);
        return match ? match.path : null;
      }
      return null;
    }
    function handleError(err) {
      if (err && process.env.CLAUDE_TERMINAL_FOCUS_DEBUG) {
        console.error("Sound playback error:", err.message);
      }
    }
    module2.exports = { WIN_SOUND_EXIT: WIN_SOUND_EXIT2, playSound, playSoundFile, discoverSystemSounds, resolveSoundPath };
  }
});

// lib/state-paths.js
var require_state_paths = __commonJS({
  "lib/state-paths.js"(exports2, module2) {
    var crypto = require("crypto");
    var os2 = require("os");
    var path2 = require("path");
    function getStateRoot() {
      return path2.join(os2.homedir(), ".claude", "focus-state");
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
    function getSignalPath2(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "signal");
    }
    function getClickedPath2(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "clicked");
    }
    function getClaimedPath2(workspaceRoot) {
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
      getSignalPath: getSignalPath2,
      getClickedPath: getClickedPath2,
      getClaimedPath: getClaimedPath2,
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
    function advanceOnPrompt(workspaceRoot, sessionId) {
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
      advanceOnPrompt,
      markResolved,
      _readSessions: readSessions,
      // Exposed for tests:
      acquireLock,
      releaseLock
    };
  }
});

// lib/click-marker.js
var require_click_marker = __commonJS({
  "lib/click-marker.js"(exports2, module2) {
    var CLICK_MARKER_STALE_MS = 60 * 60 * 1e3;
    var SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    function normalizeHost(host) {
      return host === "extension" ? "extension" : "terminal";
    }
    function parseClickMarker(content) {
      if (typeof content !== "string" || content.trim() === "") {
        return { legacy: true };
      }
      let data;
      try {
        data = JSON.parse(content);
      } catch (_) {
        return { legacy: true };
      }
      if (!data || typeof data !== "object") return { legacy: true };
      if (typeof data.timestamp === "number" && Date.now() - data.timestamp > CLICK_MARKER_STALE_MS) {
        return { stale: true };
      }
      return {
        sessionId: typeof data.sessionId === "string" ? data.sessionId : "",
        event: data.event === "completed" ? "completed" : "waiting",
        project: typeof data.project === "string" ? data.project : "Unknown",
        pids: Array.isArray(data.pids) ? data.pids.filter((p) => Number.isInteger(p) && p > 0) : [],
        shellPid: Number.isInteger(data.shellPid) && data.shellPid > 0 ? data.shellPid : 0,
        workspaceRoot: typeof data.workspaceRoot === "string" ? data.workspaceRoot : "",
        projectDir: typeof data.projectDir === "string" ? data.projectDir : "",
        aiTitle: typeof data.aiTitle === "string" ? data.aiTitle : "",
        host: normalizeHost(data.host),
        timestamp: typeof data.timestamp === "number" ? data.timestamp : Date.now()
      };
    }
    function shouldOpenClaudeSession(target) {
      return !!target && target.host === "extension" && SESSION_ID_RE.test(target.sessionId);
    }
    function buildClickMarkerPayload2({ sessionId, pids, shellPid, workspaceRoot, projectDir, event, project, aiTitle, host }) {
      return JSON.stringify({
        sessionId: sessionId || "",
        event: event === "completed" ? "completed" : "waiting",
        project: project || "Unknown",
        pids: Array.isArray(pids) ? pids : [],
        shellPid: Number.isInteger(shellPid) && shellPid > 0 ? shellPid : 0,
        workspaceRoot: workspaceRoot || "",
        projectDir: projectDir || "",
        aiTitle: typeof aiTitle === "string" ? aiTitle : "",
        host: normalizeHost(host),
        timestamp: Date.now()
      });
    }
    module2.exports = { normalizeHost, parseClickMarker, buildClickMarkerPayload: buildClickMarkerPayload2, shouldOpenClaudeSession, CLICK_MARKER_STALE_MS };
  }
});

// lib/transcript-title.js
var require_transcript_title = __commonJS({
  "lib/transcript-title.js"(exports2, module2) {
    var fs2 = require("fs");
    function readAiTitle2(transcriptPath) {
      if (typeof transcriptPath !== "string" || transcriptPath === "") return null;
      let content;
      try {
        content = fs2.readFileSync(transcriptPath, "utf8");
      } catch (_) {
        return null;
      }
      if (!content) return null;
      const lines = content.split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        if (line.indexOf('"ai-title"') === -1) continue;
        try {
          const obj = JSON.parse(line);
          if (obj && obj.type === "ai-title" && typeof obj.aiTitle === "string" && obj.aiTitle.trim() !== "") {
            return obj.aiTitle.trim();
          }
        } catch (_) {
        }
      }
      return null;
    }
    module2.exports = { readAiTitle: readAiTitle2 };
  }
});

// lib/process-tree.js
var require_process_tree = __commonJS({
  "lib/process-tree.js"(exports2, module2) {
    var { execSync: execSync2 } = require("child_process");
    var WALK_UP_LIMIT = 30;
    function snapshot() {
      if (process.platform === "win32") {
        return snapshotWindows();
      }
      return snapshotPosix();
    }
    function snapshotWindows() {
      try {
        const ps = `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress`;
        const out = execSync2(`powershell -NoProfile -NonInteractive -Command "${ps}"`, {
          encoding: "utf8",
          timeout: 5e3,
          maxBuffer: 16 * 1024 * 1024,
          stdio: ["pipe", "pipe", "pipe"]
        });
        const procs = parsePowerShellJson(out);
        if (procs.size > 0) return { procs, source: "powershell" };
      } catch (_) {
      }
      try {
        const out = execSync2(
          `wmic process get ProcessId,ParentProcessId,Name /format:csv`,
          { encoding: "utf8", timeout: 5e3, maxBuffer: 16 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] }
        );
        const procs = parseWmicCsv(out);
        if (procs.size > 0) return { procs, source: "wmic" };
      } catch (_) {
      }
      return { procs: /* @__PURE__ */ new Map(), source: "failed" };
    }
    function snapshotPosix() {
      try {
        const out = execSync2("ps -A -o pid=,ppid=,comm=", {
          encoding: "utf8",
          timeout: 3e3,
          maxBuffer: 8 * 1024 * 1024,
          stdio: ["pipe", "pipe", "pipe"]
        });
        const procs = parsePsOutput(out);
        if (procs.size > 0) return { procs, source: "ps" };
      } catch (_) {
      }
      return { procs: /* @__PURE__ */ new Map(), source: "failed" };
    }
    function parsePowerShellJson(text) {
      const procs = /* @__PURE__ */ new Map();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (_) {
        return procs;
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const row of list) {
        if (!row || typeof row !== "object") continue;
        const pid = toInt(row.ProcessId);
        const ppid = toInt(row.ParentProcessId);
        const name = typeof row.Name === "string" ? row.Name : "";
        if (pid > 0) procs.set(pid, { pid, ppid, name });
      }
      return procs;
    }
    function parseWmicCsv(text) {
      const procs = /* @__PURE__ */ new Map();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) return procs;
      const header = lines[0].split(",").map((s) => s.trim().toLowerCase());
      const nameIdx = header.indexOf("name");
      const pidIdx = header.indexOf("processid");
      const ppidIdx = header.indexOf("parentprocessid");
      if (pidIdx < 0 || ppidIdx < 0) return procs;
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(",");
        const pid = toInt(cols[pidIdx]);
        const ppid = toInt(cols[ppidIdx]);
        const name = nameIdx >= 0 ? (cols[nameIdx] || "").trim() : "";
        if (pid > 0) procs.set(pid, { pid, ppid, name });
      }
      return procs;
    }
    function parsePsOutput(text) {
      const procs = /* @__PURE__ */ new Map();
      for (const line of text.split("\n")) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = toInt(m[1]);
        const ppid = toInt(m[2]);
        const name = m[3].trim();
        if (pid > 0) procs.set(pid, { pid, ppid, name });
      }
      return procs;
    }
    function toInt(value) {
      const n = parseInt(value, 10);
      return Number.isFinite(n) ? n : 0;
    }
    function walkUp2(snapshotResult, pid, limit = WALK_UP_LIMIT) {
      const { procs } = snapshotResult;
      const chain = [];
      const seen = /* @__PURE__ */ new Set();
      let current = pid;
      while (current && current > 0 && chain.length < limit) {
        if (seen.has(current)) break;
        seen.add(current);
        const node = procs.get(current);
        if (!node) {
          chain.push({ pid: current, ppid: 0, name: "" });
          break;
        }
        chain.push(node);
        if (!node.ppid || node.ppid === current) break;
        current = node.ppid;
      }
      return chain;
    }
    function walkDown(snapshotResult, rootPid) {
      const { procs } = snapshotResult;
      const childIndex = /* @__PURE__ */ new Map();
      for (const node of procs.values()) {
        if (!node.ppid) continue;
        if (!childIndex.has(node.ppid)) childIndex.set(node.ppid, []);
        childIndex.get(node.ppid).push(node.pid);
      }
      const result = /* @__PURE__ */ new Set();
      const stack = [rootPid];
      while (stack.length) {
        const pid = stack.pop();
        if (result.has(pid)) continue;
        result.add(pid);
        const children = childIndex.get(pid);
        if (children) stack.push(...children);
      }
      return result;
    }
    module2.exports = {
      snapshot,
      walkUp: walkUp2,
      walkDown,
      // Exposed for tests:
      parsePowerShellJson,
      parseWmicCsv,
      parsePsOutput,
      WALK_UP_LIMIT
    };
  }
});

// lib/claude-pid.js
var require_claude_pid = __commonJS({
  "lib/claude-pid.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var isClaude = (name) => /(^|[/\\])claude(\.exe)?$/i.test(name || "");
    function findClaudePid2(chain, configDir, sessionId) {
      const marked = chain.map(({ pid }) => {
        try {
          return { pid, marker: JSON.parse(fs2.readFileSync(path2.join(configDir, "sessions", `${pid}.json`), "utf8")) };
        } catch (_) {
          return null;
        }
      }).filter(Boolean);
      const node = marked.find(({ marker }) => marker.sessionId === sessionId) || chain.find(({ name }) => isClaude(name)) || marked[0];
      return node ? node.pid : 0;
    }
    module2.exports = { findClaudePid: findClaudePid2 };
  }
});

// lib/code-build.js
var require_code_build = __commonJS({
  "lib/code-build.js"(exports2, module2) {
    "use strict";
    var BUILDS = [
      { id: "insiders", re: /^Code - Insiders\.exe$/i, scheme: "vscode-insiders", cli: "code-insiders" },
      { id: "stable", re: /^Code\.exe$/i, scheme: "vscode", cli: "code" },
      { id: "vscodium", re: /^(VSCodium|Codium)\.exe$/i, scheme: "vscodium", cli: "codium" },
      { id: "cursor", re: /^Cursor\.exe$/i, scheme: "cursor", cli: "cursor" },
      { id: "windsurf", re: /^Windsurf\.exe$/i, scheme: "windsurf", cli: "windsurf" }
    ];
    var CLI_PREFERENCE = ["code", "code-insiders", "codium", "cursor", "windsurf"];
    function buildFor(name) {
      if (typeof name !== "string" || name === "") return null;
      const base = name.replace(/^.*[/\\]/, "");
      return BUILDS.find((b) => b.re.test(base)) || null;
    }
    function classifyBuild2(name) {
      const b = buildFor(name);
      return b ? b.id : null;
    }
    function schemeForBinaryName2(binaryName, fallback = "vscode") {
      const b = buildFor(binaryName);
      return b ? b.scheme : fallback;
    }
    function cliForBinaryName(binaryName) {
      const b = buildFor(binaryName);
      return b ? b.cli : null;
    }
    function resolveCodeCli({ binaryName, probe, fallback = "code" } = {}) {
      const mapped = cliForBinaryName(binaryName);
      if (mapped) {
        if (typeof probe !== "function" || probe(mapped)) return mapped;
      }
      if (typeof probe === "function") {
        for (const cli of CLI_PREFERENCE) {
          if (probe(cli)) return cli;
        }
      }
      return fallback;
    }
    var MAC_EXTENSION_HOST_RE = /^(Code|Code - Insiders|Cursor|VSCodium|Windsurf) Helper \(Plugin\)$/;
    var LINUX_EXTENSION_HOST_RE = /^(code|code-insiders|codium|vscodium|cursor|windsurf)$/;
    function isEditorExtensionHost(name) {
      if (typeof name !== "string") return false;
      const base = name.replace(/^.*[/\\]/, "");
      return !!classifyBuild2(base) || MAC_EXTENSION_HOST_RE.test(base) || LINUX_EXTENSION_HOST_RE.test(base);
    }
    function detectSessionHost2(chain, env = {}) {
      const isClaude = (p) => p && typeof p.name === "string" && /^claude(\.exe)?$/i.test(p.name.replace(/^.*[/\\]/, ""));
      const list = Array.isArray(chain) ? chain : [];
      const i = list.findIndex(isClaude);
      const nested = i !== -1 && list.slice(i + 1).some(isClaude);
      if (env && env.CLAUDE_CODE_ENTRYPOINT === "claude-vscode" && !nested) return "extension";
      if (i === -1) return "terminal";
      const parent = list[i + 1];
      return parent && isEditorExtensionHost(parent.name) ? "extension" : "terminal";
    }
    module2.exports = {
      BUILDS,
      detectSessionHost: detectSessionHost2,
      CLI_PREFERENCE,
      classifyBuild: classifyBuild2,
      schemeForBinaryName: schemeForBinaryName2,
      cliForBinaryName,
      resolveCodeCli
    };
  }
});

// lib/hook-input.js
var require_hook_input = __commonJS({
  "lib/hook-input.js"(exports2, module2) {
    var SKIP_NOTIFICATION_TYPES = /* @__PURE__ */ new Set([
      "auth_success",
      "elicitation_complete",
      "elicitation_response",
      "agent_needs_input",
      "agent_completed"
    ]);
    var PRIMARY_NOTIFICATION_TYPES = {
      elicitation_dialog: { event: "waiting", dedupEventName: "ElicitationNotification" }
    };
    function classifyHookInput2(input) {
      const raw = input && typeof input.hook_event_name === "string" ? input.hook_event_name : "";
      const lower = raw.toLowerCase();
      if (lower === "stop") {
        return { skip: false, event: "completed", hookEventName: raw, dedupEventName: raw };
      }
      if (lower === "notification") {
        const nType = input && typeof input.notification_type === "string" ? input.notification_type : "";
        if (SKIP_NOTIFICATION_TYPES.has(nType)) return { skip: true };
        const primary = PRIMARY_NOTIFICATION_TYPES[nType];
        if (primary) {
          return { skip: false, event: primary.event, hookEventName: raw, dedupEventName: primary.dedupEventName };
        }
        return { skip: false, event: "waiting", hookEventName: raw, dedupEventName: raw };
      }
      return { skip: false, event: "waiting", hookEventName: raw, dedupEventName: raw };
    }
    var MAX_QUESTION_LEN = 120;
    function extractQuestionText2(toolName, toolInput) {
      if (toolName !== "AskUserQuestion") return "";
      if (!toolInput || typeof toolInput !== "object") return "";
      const questions = Array.isArray(toolInput.questions) ? toolInput.questions : [];
      const first = questions.find((q) => q && typeof q.question === "string" && q.question.trim() !== "");
      if (!first) return "";
      let text = first.question.trim().replace(/\s+/g, " ");
      if (text.length > MAX_QUESTION_LEN) text = text.slice(0, MAX_QUESTION_LEN - 1) + "\u2026";
      return text;
    }
    module2.exports = {
      classifyHookInput: classifyHookInput2,
      extractQuestionText: extractQuestionText2,
      SKIP_NOTIFICATION_TYPES,
      PRIMARY_NOTIFICATION_TYPES,
      MAX_QUESTION_LEN
    };
  }
});

// lib/terminal-match.js
var require_terminal_match = __commonJS({
  "lib/terminal-match.js"(exports2, module2) {
    var DEFAULT_SHELL_NAMES = /* @__PURE__ */ new Set([
      "bash",
      "powershell",
      "pwsh",
      "cmd",
      "zsh",
      "sh",
      "fish",
      "terminal",
      "shell",
      "git bash",
      "command prompt"
    ]);
    var CLAUDE_TITLE_MARKERS = ["\u2733", "\u2692", "\u25A3", "\u273B", "\u25D0", "\u25D1"];
    var LEADING_STATUS_RE = /^\s*(?:(?:\$\([A-Za-z0-9~-]+\)|💤)\s*)*/u;
    function cleanTerminalName(name) {
      if (typeof name !== "string") return "";
      return name.replace(LEADING_STATUS_RE, "").trim();
    }
    var PROJECT_NAME_MIN_LEN = 4;
    function matchTerminal(terminals, signal) {
      if (!Array.isArray(terminals) || terminals.length === 0) return null;
      const sig = signal || {};
      const pidSet = /* @__PURE__ */ new Set([
        ...Array.isArray(sig.pids) ? sig.pids : [],
        ...sig.shellPid ? [sig.shellPid] : []
      ]);
      const pidMatches = terminals.filter((t) => t.pid && pidSet.has(t.pid));
      if (pidMatches.length === 1) {
        const t = pidMatches[0];
        const why = sig.shellPid === t.pid ? `shellPid=${t.pid}` : `pid=${t.pid} in signal.pids`;
        return { index: t.index, tier: "pid", reason: why };
      }
      if (sig.shellPid && pidMatches.length === 0 && sig.pidChainSource === "ps") {
        return null;
      }
      const workspaceRoot = normalizePath(sig.workspaceRoot || "");
      const projectDir = normalizePath(sig.projectDir || "");
      if (workspaceRoot || projectDir) {
        const cwdMatches = terminals.filter((t) => {
          const cwd = normalizePath(t.cwd || "");
          if (!cwd) return false;
          if (workspaceRoot && cwd === workspaceRoot) return true;
          if (projectDir && cwd === projectDir) return true;
          if (workspaceRoot && cwd.startsWith(workspaceRoot + "/")) return true;
          if (projectDir && cwd.startsWith(projectDir + "/")) return true;
          return false;
        });
        if (cwdMatches.length === 1) {
          const t = cwdMatches[0];
          return { index: t.index, tier: "cwd", reason: `cwd=${t.cwd}` };
        }
      }
      const aiTitle = (sig.aiTitle || "").trim();
      if (aiTitle && aiTitle.length >= 4) {
        const titleMatches = terminals.filter((t) => (t.name || "").includes(aiTitle));
        if (titleMatches.length === 1) {
          const t = titleMatches[0];
          return { index: t.index, tier: "ai-title", reason: `name contains "${aiTitle}"` };
        }
      }
      const project = (sig.project || "").toLowerCase();
      const projectOk = project.length >= PROJECT_NAME_MIN_LEN;
      const markerMatches = terminals.filter((t) => {
        const name = t.name || "";
        if (!name) return false;
        for (const m of CLAUDE_TITLE_MARKERS) {
          if (name.includes(m)) return true;
        }
        const lower = name.toLowerCase();
        if (lower.includes("claude")) return true;
        if (projectOk && lower.includes(project)) return true;
        return false;
      });
      if (markerMatches.length === 1) {
        const t = markerMatches[0];
        return { index: t.index, tier: "claude-marker", reason: `name="${t.name}"` };
      }
      const nonDefault = terminals.filter((t) => !isDefaultShellName(t.name));
      if (nonDefault.length === 1) {
        const t = nonDefault[0];
        return { index: t.index, tier: "non-default-name", reason: `only non-default-named terminal: "${t.name}"` };
      }
      return null;
    }
    function isDefaultShellName(name) {
      const trimmed = cleanTerminalName(name).toLowerCase();
      if (!trimmed) return true;
      if (DEFAULT_SHELL_NAMES.has(trimmed)) return true;
      const stripped = trimmed.replace(/\s*\(\d+\)\s*$/, "");
      return DEFAULT_SHELL_NAMES.has(stripped);
    }
    function normalizePath(p) {
      if (!p) return "";
      let s = String(p).replace(/\\/g, "/").replace(/\/+$/, "");
      if (/^[a-zA-Z]:\//.test(s)) s = s.charAt(0).toLowerCase() + s.slice(1);
      return s;
    }
    module2.exports = {
      matchTerminal,
      isDefaultShellName,
      cleanTerminalName,
      normalizePath,
      DEFAULT_SHELL_NAMES,
      CLAUDE_TITLE_MARKERS
    };
  }
});

// lib/terminal-names.js
var require_terminal_names = __commonJS({
  "lib/terminal-names.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getStateDir: getStateDir2 } = require_state_paths();
    var { isDefaultShellName, cleanTerminalName, CLAUDE_TITLE_MARKERS } = require_terminal_match();
    var NAME_CACHE_HEARTBEAT_MS = 60 * 1e3;
    var NAME_CACHE_STALE_MS = 5 * 60 * 1e3;
    var MAX_CUSTOM_NAME_LEN = 60;
    function isCustomTerminalName(name, { aiTitle = "", project = "" } = {}) {
      if (typeof name !== "string") return false;
      const trimmed = cleanTerminalName(name);
      if (!trimmed) return false;
      if (isDefaultShellName(trimmed)) return false;
      for (const marker of CLAUDE_TITLE_MARKERS) {
        if (trimmed.includes(marker)) return false;
      }
      const lower = trimmed.toLowerCase();
      if (lower.includes("claude")) return false;
      if (aiTitle && lower.includes(String(aiTitle).trim().toLowerCase())) return false;
      const deduped = lower.replace(/\s*\(\d+\)\s*$/, "");
      if (project && deduped === String(project).trim().toLowerCase()) return false;
      return true;
    }
    function getTerminalNamesPath(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), "terminal-names");
    }
    function writeTerminalNamesCache(workspaceRoot, names) {
      try {
        const dir = getStateDir2(workspaceRoot);
        fs2.mkdirSync(dir, { recursive: true });
        const p = getTerminalNamesPath(workspaceRoot);
        const tmp = `${p}.tmp.${process.pid}`;
        fs2.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), names: names || {} }));
        fs2.renameSync(tmp, p);
        return true;
      } catch (_) {
        return false;
      }
    }
    function readTerminalNamesCache2(workspaceRoot, staleMs = NAME_CACHE_STALE_MS) {
      try {
        const raw = fs2.readFileSync(getTerminalNamesPath(workspaceRoot), "utf8");
        const data = JSON.parse(raw);
        if (!data || typeof data !== "object" || !data.names || typeof data.names !== "object") return null;
        if (typeof data.updatedAt !== "number" || Date.now() - data.updatedAt > staleMs) return null;
        return data;
      } catch (_) {
        return null;
      }
    }
    function lookupCustomName2(cache, { shellPid = 0, pids = [] } = {}, ctx = {}) {
      if (!cache || !cache.names) return "";
      const tryPid = (pid) => {
        if (!pid) return "";
        const name = cache.names[String(pid)];
        if (typeof name !== "string" || !isCustomTerminalName(name, ctx)) return "";
        const trimmed = cleanTerminalName(name);
        return trimmed.length > MAX_CUSTOM_NAME_LEN ? trimmed.slice(0, MAX_CUSTOM_NAME_LEN - 1) + "\u2026" : trimmed;
      };
      const fromShell = tryPid(shellPid);
      if (fromShell) return fromShell;
      for (const pid of Array.isArray(pids) ? pids : []) {
        const hit = tryPid(pid);
        if (hit) return hit;
      }
      return "";
    }
    module2.exports = {
      isCustomTerminalName,
      cleanTerminalName,
      getTerminalNamesPath,
      writeTerminalNamesCache,
      readTerminalNamesCache: readTerminalNamesCache2,
      lookupCustomName: lookupCustomName2,
      NAME_CACHE_HEARTBEAT_MS,
      NAME_CACHE_STALE_MS,
      MAX_CUSTOM_NAME_LEN
    };
  }
});

// lib/mac-code-cli.js
var require_mac_code_cli = __commonJS({
  "lib/mac-code-cli.js"(exports2, module2) {
    "use strict";
    var fs2 = require("fs");
    var os2 = require("os");
    var path2 = require("path");
    var { getStateDir: getStateDir2 } = require_state_paths();
    var EDITOR_HOST_FILE = "editor-host";
    var EDITOR_HOST_VERSION = 1;
    var SCHEME_CLI_NAMES = {
      vscode: ["code"],
      "vscode-insiders": ["code-insiders"],
      vscodium: ["codium"],
      "vscodium-insiders": ["codium-insiders"],
      "vscode-oss": ["codium", "code-oss"],
      "code-oss": ["code-oss"],
      cursor: ["cursor"],
      windsurf: ["windsurf"]
    };
    function safeCliName2(value) {
      if (typeof value !== "string") return "";
      const name = value.trim();
      if (!name || path2.basename(name) !== name) return "";
      return /^[A-Za-z0-9._-]+$/.test(name) ? name : "";
    }
    function expandHome(value, homeDir = os2.homedir()) {
      if (typeof value !== "string") return "";
      const trimmed = value.trim();
      if (trimmed === "~") return homeDir;
      if (trimmed.startsWith("~/")) return path2.join(homeDir, trimmed.slice(2));
      return trimmed;
    }
    function isExecutable2(filePath, fsLike = fs2) {
      if (!filePath || !path2.isAbsolute(filePath)) return false;
      try {
        fsLike.accessSync(filePath, fs2.constants.X_OK);
        return true;
      } catch (_) {
        return false;
      }
    }
    function readApplicationName(appRoot, fsLike = fs2) {
      if (!appRoot) return "";
      try {
        const product = JSON.parse(fsLike.readFileSync(path2.join(appRoot, "product.json"), "utf8"));
        return safeCliName2(product && product.applicationName);
      } catch (_) {
        return "";
      }
    }
    function appRootFromExecPath(execPath) {
      if (typeof execPath !== "string" || !execPath) return "";
      const normalized = execPath.replace(/\\/g, "/");
      const marker = "/Contents/MacOS/";
      const index = normalized.indexOf(marker);
      if (index < 0) return "";
      return path2.join(normalized.slice(0, index), "Contents", "Resources", "app");
    }
    function resolveMacCodeCli({
      overridePath = "",
      appRoot = "",
      uriScheme = "",
      execPath = "",
      homeDir = os2.homedir(),
      fsLike = fs2
    } = {}) {
      const override = expandHome(overridePath, homeDir);
      if (isExecutable2(override, fsLike)) {
        return {
          codeCliPath: override,
          cliName: path2.basename(override),
          uriScheme: typeof uriScheme === "string" ? uriScheme : "",
          source: "override"
        };
      }
      const roots = [];
      const addRoot = (root) => {
        if (typeof root === "string" && root && !roots.includes(root)) roots.push(root);
      };
      addRoot(appRoot);
      addRoot(appRootFromExecPath(execPath));
      const names = [];
      const addName = (name) => {
        const safe = safeCliName2(name);
        if (safe && !names.includes(safe)) names.push(safe);
      };
      for (const root of roots) addName(readApplicationName(root, fsLike));
      const scheme = typeof uriScheme === "string" ? uriScheme.trim().toLowerCase() : "";
      for (const name of SCHEME_CLI_NAMES[scheme] || []) addName(name);
      addName(scheme);
      for (const root of roots) {
        for (const name of names) {
          const candidate = path2.join(root, "bin", name);
          if (isExecutable2(candidate, fsLike)) {
            return {
              codeCliPath: candidate,
              cliName: name,
              uriScheme: typeof uriScheme === "string" ? uriScheme : "",
              source: "app-root"
            };
          }
        }
      }
      return null;
    }
    function getEditorHostPath(workspaceRoot) {
      return path2.join(getStateDir2(workspaceRoot), EDITOR_HOST_FILE);
    }
    function normalizeEditorHost2(value) {
      if (!value || typeof value !== "object") return null;
      const codeCliPath = typeof value.codeCliPath === "string" ? value.codeCliPath : "";
      if (!path2.isAbsolute(codeCliPath)) return null;
      return {
        version: EDITOR_HOST_VERSION,
        platform: "darwin",
        codeCliPath,
        cliName: safeCliName2(value.cliName) || path2.basename(codeCliPath),
        uriScheme: typeof value.uriScheme === "string" ? value.uriScheme : "",
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : 0
      };
    }
    function writeEditorHost(workspaceRoot, host, fsLike = fs2) {
      const normalized = normalizeEditorHost2({ ...host, updatedAt: Date.now() });
      if (!normalized) return false;
      const finalPath = getEditorHostPath(workspaceRoot);
      const tmpPath = `${finalPath}.tmp.${process.pid}.${Date.now()}`;
      try {
        fsLike.mkdirSync(path2.dirname(finalPath), { recursive: true });
        fsLike.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2));
        fsLike.renameSync(tmpPath, finalPath);
        return true;
      } catch (_) {
        try {
          fsLike.unlinkSync(tmpPath);
        } catch (_2) {
        }
        return false;
      }
    }
    function readEditorHost2(workspaceRoot, fsLike = fs2) {
      try {
        return normalizeEditorHost2(JSON.parse(fsLike.readFileSync(getEditorHostPath(workspaceRoot), "utf8")));
      } catch (_) {
        return null;
      }
    }
    module2.exports = {
      EDITOR_HOST_FILE,
      EDITOR_HOST_VERSION,
      SCHEME_CLI_NAMES,
      safeCliName: safeCliName2,
      expandHome,
      isExecutable: isExecutable2,
      readApplicationName,
      appRootFromExecPath,
      resolveMacCodeCli,
      getEditorHostPath,
      normalizeEditorHost: normalizeEditorHost2,
      writeEditorHost,
      readEditorHost: readEditorHost2
    };
  }
});

// lib/mac-host-app.js
var require_mac_host_app = __commonJS({
  "lib/mac-host-app.js"(exports2, module2) {
    "use strict";
    var fs2 = require("fs");
    var path2 = require("path");
    function appBundleFromExecPath(execPath) {
      if (typeof execPath !== "string") return "";
      const m = execPath.match(/^(\/.*?\.app)\//);
      return m ? m[1] : "";
    }
    function findHostAppBundle(chain, claudePid) {
      const list = Array.isArray(chain) ? chain : [];
      const claudeIndex = claudePid ? list.findIndex((n) => n && n.pid === claudePid) : -1;
      for (const node of list.slice(claudeIndex + 1)) {
        const bundle = appBundleFromExecPath(node && node.name);
        if (bundle) return bundle;
      }
      return "";
    }
    function isCodeFamilyBundle(bundle, fsLike = fs2) {
      if (!bundle) return false;
      try {
        return fsLike.statSync(path2.join(bundle, "Contents", "Resources", "app", "bin")).isDirectory();
      } catch (_) {
        return false;
      }
    }
    function foreignHostApp2(chain, claudePid, fsLike = fs2) {
      const bundle = findHostAppBundle(chain, claudePid);
      if (!bundle || isCodeFamilyBundle(bundle, fsLike)) return "";
      return bundle;
    }
    module2.exports = {
      appBundleFromExecPath,
      findHostAppBundle,
      isCodeFamilyBundle,
      foreignHostApp: foreignHostApp2
    };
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

// lib/attention-state.js
var require_attention_state = __commonJS({
  "lib/attention-state.js"(exports2, module2) {
    var fs2 = require("fs");
    var os2 = require("os");
    var path2 = require("path");
    var SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
    var CARRY_OVER = ["cwd", "configDir", "claudePid", "shellPid", "transcriptPath"];
    var STICKY = ["openAsk", "ask", "asks", "told", "mail", "declares", "shells"];
    var NOTIFY_STATES = /* @__PURE__ */ new Set(["needs-you", "done"]);
    var STOP_REASONS = /* @__PURE__ */ new Set(["stop", "raised", "undeclared", "declared", "left-open", "peer-gone", "stale"]);
    function getAttentionDir() {
      return path2.join(os2.homedir(), ".claude-shared", "session-attention");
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
    function shouldNotifyTransition2(previous, next) {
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
    module2.exports = { getAttentionDir, getAttentionPath, readAttentionState: readAttentionState2, writeAttentionState: writeAttentionState2, shouldNotifyTransition: shouldNotifyTransition2 };
  }
});

// lib/peer-status.js
var require_peer_status = __commonJS({
  "lib/peer-status.js"(exports2, module2) {
    var fs2 = require("fs");
    var os2 = require("os");
    var path2 = require("path");
    var { execFile: execFile2, execFileSync } = require("child_process");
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
      const home = os2.homedir();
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
      const home = os2.homedir();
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
      return new Promise((resolve) => execFile2(...cli, (err, stdout) => resolve(err ? "" : stdout)));
    }
    function chatNameOf(sessionId) {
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
    async function allGone2(names, run = ask) {
      for (const name of new Set(names)) if (!await peerGone(name, run)) return false;
      return true;
    }
    async function openPeersIn2(text, run = ask) {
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
    module2.exports = { allGone: allGone2, chatPaths, chatNameOf, openPeersIn: openPeersIn2, openSessions, alive };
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
    function sameQuestionElsewhere(sessionId, was, sessions = openSessions) {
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
    function sharedNote({ title, question }, chat) {
      const how = chat ? `agent-chat, to \`${chat.name}\` in project \`${chat.project}\`` : `SendMessage, to "${title}"`;
      return `The tab "${title}" is waiting for the user with what looks like a question they just answered here: "${question.replace(/\*+/g, "").slice(0, 160).trim()}". If their message answers that one too, send that tab one direct message with their exact words (${how}), never a broadcast. It is information for that tab, not an approval to commit, push, merge or delete. If it is a different question, do nothing and don't mention this.`;
    }
    module2.exports = { questionsIn, match, sameQuestionElsewhere, sharedNote };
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
    function pendingMail2(entries, carried = []) {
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
    function savedAsks2(s) {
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
      let asks = outOfReach ? savedAsks2({ openAsk, ...saved }) : [];
      for (const { text, at, midTurn } of textsSoFar(entries)) {
        if (text === msg) continue;
        if (handedOff > at) continue;
        const reply = parseStatus(text, declares);
        const left = midTurn ? "" : !reply.status && openAsk ? askOf(reply.body) : askIn(reply);
        asks = afterReply(asks, reply, left, midTurn);
      }
      return asks;
    }
    function asksNow(state, entries) {
      let asks = savedAsks2(state);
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
    function runningShells2(payload, before) {
      const was = Array.isArray(before) ? before : [];
      const tasks = payload && Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
      return tasks.filter((t) => t && t.type === "shell" && t.id).map(({ id }) => ({ id, old: was.some((s) => s && s.id === id && s.old) }));
    }
    function classifyStop2(payload, entries, opts = {}) {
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
      const mail = opts.mail || pendingMail2(turn);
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
    module2.exports = { classifyStop: classifyStop2, runningShells: runningShells2, savedAsks: savedAsks2, asksNow, pendingMail: pendingMail2, entryOrigin, assistantText, MAX_DETAIL };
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
    function logTransition2({ sessionId, previous, next, event, him, cwd, transcriptPath, lastMessage, now = Date.now(), maxBytes = MAX_BYTES }) {
      try {
        if (!sessionId || !markChanged(previous, next)) return false;
        if (!next.declares && !(previous && previous.declares)) return false;
        const entry = {
          ts: new Date(now).toISOString(),
          sessionId,
          title: sessionTitle(transcriptPath),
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
    function logSameQuestion({ sessionId, transcriptPath, cwd, found, now = Date.now() }) {
      try {
        append({
          ts: new Date(now).toISOString(),
          sessionId,
          title: sessionTitle(transcriptPath),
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
    module2.exports = { getLogPath, sessionTitle, markChanged, logTransition: logTransition2, logSameQuestion, removeLog, MAX_BYTES, TAIL_CHARS };
  }
});

// lib/stale-waits.js
var require_stale_waits = __commonJS({
  "lib/stale-waits.js"(exports2, module2) {
    var fs2 = require("fs");
    var path2 = require("path");
    var { getAttentionDir, readAttentionState: readAttentionState2, writeAttentionState: writeAttentionState2 } = require_attention_state();
    var { logTransition: logTransition2 } = require_attention_log();
    var { openPeersIn: openPeersIn2, alive } = require_peer_status();
    var STALE_MS = 2 * 60 * 60 * 1e3;
    var DAY_MS = 24 * 60 * 60 * 1e3;
    var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var MONTH = `(${MONTHS.join("|")})[a-z]*`;
    var DATE = new RegExp(`\\b(\\d{4})-(\\d\\d)-(\\d\\d)\\b|\\b(\\d{1,2})(?:st|nd|rd|th)? ${MONTH}\\b|\\b${MONTH} (\\d{1,2})(?:st|nd|rd|th)?\\b`, "g");
    var MAX_DAYS = 60;
    function namedDay(text, now) {
      const today = new Date(now);
      let last = 0;
      for (const [, y, m, d, d1, m1, m2, d2] of String(text || "").matchAll(DATE)) {
        const month = y ? Number(m) - 1 : MONTHS.indexOf(m1 || m2);
        const dayOfMonth = Number(d || d1 || d2);
        for (const year of y ? [Number(y)] : [today.getFullYear(), today.getFullYear() + 1]) {
          const day = new Date(year, month, dayOfMonth);
          const at = day.getTime();
          if (day.getMonth() === month && at > now && at < now + MAX_DAYS * DAY_MS) last = Math.max(last, at);
        }
      }
      return last;
    }
    function staleAt2(now, text) {
      const limit = /\blater\b/i.test(text || "") ? DAY_MS : STALE_MS;
      return new Date(Math.max(now + limit, namedDay(text, now))).toISOString();
    }
    async function sweepStaleWaits({ now = Date.now(), isAlive = alive, openPeers = openPeersIn2 } = {}) {
      const raised = [];
      let names;
      try {
        names = fs2.readdirSync(getAttentionDir());
      } catch (_) {
        return raised;
      }
      for (const name of names) {
        if (path2.extname(name) !== ".json") continue;
        const s = readAttentionState2(path2.basename(name, ".json"));
        if (!s || s.state !== "waiting" || !(Date.parse(s.staleAt) <= now) || !isAlive(s.claudePid)) continue;
        const peers = Array.isArray(s.peers) ? s.peers : [];
        const { open, answered } = await openPeers(s.detail);
        const note = (more) => writeAttentionState2(s.sessionId, { ...s, unansweredSince: void 0, ...more }, { now: Date.parse(s.updatedAt) || now });
        if (open.length > 0) {
          if (s.unansweredSince || open.join() !== peers.join()) note({ peers: open });
          continue;
        }
        if (!answered) {
          if (!s.unansweredSince) note({ unansweredSince: new Date(now).toISOString() });
          if (!(Date.parse(s.unansweredSince) + STALE_MS <= now)) continue;
        }
        const why = !answered ? "and agent-chat didn't answer whether that session is still open" : peers.length > 0 ? `${peers.join(" and ")} closed` : 'nothing can wake it, write "check" here';
        const next = { state: "needs-you", reason: "stale", detail: `still waiting on ${s.detail || "something"}`.slice(0, 118 - why.length) + `, ${why}` };
        const res = writeAttentionState2(s.sessionId, next, { now });
        if (!res.written) continue;
        logTransition2({ sessionId: s.sessionId, previous: res.previous, next, event: "stale", cwd: s.cwd, transcriptPath: s.transcriptPath, now });
        raised.push(s.sessionId);
      }
      return raised;
    }
    module2.exports = { staleAt: staleAt2, sweepStaleWaits, STALE_MS };
  }
});

// lib/close-check.js
var require_close_check = __commonJS({
  "lib/close-check.js"(exports2, module2) {
    var fs2 = require("fs");
    var os2 = require("os");
    var path2 = require("path");
    var readline = require("readline");
    var { execFile: execFile2 } = require("child_process");
    var EDIT_TOOLS = /* @__PURE__ */ new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
    var PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
    var LATE_MS = 2e3;
    var NO_RESULT_MS = 10 * 60 * 1e3;
    var INTERESTING = /"(?:Edit|Write|MultiEdit|NotebookEdit)"|git[^\n]{0,80}\bcommit\b|worktree add|gh pr create|EnterWorktree|"tool_result"/;
    function run(cmd, args, timeout) {
      return new Promise((resolve) => {
        execFile2(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
      });
    }
    async function collect(transcriptPath, since = 0) {
      const did = { files: /* @__PURE__ */ new Set(), commitDirs: /* @__PURE__ */ new Set(), worktreeRuns: /* @__PURE__ */ new Map(), prs: /* @__PURE__ */ new Set(), startedAt: since ? new Date(since).toISOString() : "" };
      const prCalls = /* @__PURE__ */ new Set();
      const running = /* @__PURE__ */ new Set();
      const addsWorktree = (id, at) => {
        if (!at || did.worktreeRuns.has(id)) return;
        did.worktreeRuns.set(id, { from: at, to: at + NO_RESULT_MS });
        running.add(id);
      };
      let input;
      try {
        fs2.accessSync(transcriptPath, fs2.constants.R_OK);
        input = fs2.createReadStream(transcriptPath, "utf8");
      } catch (_) {
        return did;
      }
      for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
        if (!did.startedAt) {
          const m = /"timestamp":"([^"]+)"/.exec(line);
          if (m) did.startedAt = m[1];
        }
        if (!INTERESTING.test(line)) continue;
        if (line.includes('"tool_result"') && !line.includes('"tool_use"') && prCalls.size === 0 && running.size === 0) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch (_) {
          continue;
        }
        if (since && !(Date.parse(e && e.timestamp) >= since)) continue;
        const content = e && e.message && e.message.content;
        if (!Array.isArray(content)) continue;
        for (const b of content) {
          if (!b) continue;
          const i = b.input || {};
          if (b.type === "tool_use" && EDIT_TOOLS.has(b.name)) {
            const f = i.file_path || i.notebook_path;
            if (typeof f === "string" && path2.isAbsolute(f)) did.files.add(f);
          } else if (b.type === "tool_use" && b.name === "Bash" && typeof i.command === "string") {
            const cmd = i.command;
            if (/\bgit\b[^\n;&|]*\bcommit\b/.test(cmd)) {
              if (e.cwd) did.commitDirs.add(e.cwd);
              for (const m of cmd.matchAll(/(?:\bcd|\bgit -C)\s+("[^"]+"|'[^']+'|\S+)/g)) {
                const d = m[1].replace(/^["']|["']$/g, "").replace(/^~(?=\/|$)/, os2.homedir());
                if (path2.isAbsolute(d)) did.commitDirs.add(d);
              }
            }
            if (/\bgit\b[^\n;&|]*\bworktree add\b/.test(cmd)) addsWorktree(b.id, Date.parse(e.timestamp));
            if (/\bgh pr create\b/.test(cmd)) prCalls.add(b.id);
          } else if (b.type === "tool_use" && b.name === "EnterWorktree") {
            addsWorktree(b.id, Date.parse(e.timestamp));
          } else if (b.type === "tool_result" && prCalls.has(b.tool_use_id)) {
            prCalls.delete(b.tool_use_id);
            const url = PR_URL.exec(JSON.stringify(b.content || ""));
            if (url && !b.is_error) did.prs.add(url[0]);
          }
          if (b.type === "tool_result" && running.has(b.tool_use_id) && e.timestamp) {
            running.delete(b.tool_use_id);
            did.worktreeRuns.get(b.tool_use_id).to = Date.parse(e.timestamp);
          }
        }
      }
      return did;
    }
    function existingDir(p) {
      let d = p;
      for (; ; ) {
        try {
          if (fs2.statSync(d).isDirectory()) return d;
        } catch (_) {
        }
        const up = path2.dirname(d);
        if (up === d) return d;
        d = up;
      }
    }
    function real(p) {
      try {
        return fs2.realpathSync(p);
      } catch (_) {
        return p;
      }
    }
    function worktreeMadeAt(dir) {
      try {
        const gitDir = /^gitdir: (.*)$/m.exec(fs2.readFileSync(path2.join(dir, ".git"), "utf8"))[1].trim();
        return fs2.statSync(path2.join(path2.resolve(dir, gitDir), "commondir")).mtimeMs;
      } catch (_) {
        return 0;
      }
    }
    async function repoOf(dir, git) {
      const out = await git(["-C", existingDir(dir), "rev-parse", "--show-toplevel"]);
      return out ? real(out.trim()) : null;
    }
    function prWaitsOn(pr) {
      const checks = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : [];
      const failed = checks.some((c) => /^(FAILURE|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED)$/.test(c.conclusion || c.state || ""));
      if (failed || pr.isDraft || pr.reviewDecision === "CHANGES_REQUESTED") return "him";
      const pending = checks.some((c) => c.status && c.status !== "COMPLETED" || c.state === "PENDING" || c.state === "EXPECTED");
      return pending || pr.reviewDecision === "REVIEW_REQUIRED" ? "other" : "him";
    }
    async function leftOpen2(transcriptPath, { git, gh, since = 0, reply = "" } = {}) {
      const runGit = git || ((args) => run("git", ["--no-optional-locks", ...args], 5e3));
      const runGh = gh || ((args) => run("gh", args, 8e3));
      const did = await collect(transcriptPath, since);
      const mine = [];
      const others = [];
      const reported = /* @__PURE__ */ new Set();
      const count = (out) => out ? out.split("\n").filter(Boolean).length : 0;
      const hasRemote = async (dir) => !!(await runGit(["-C", dir, "remote"]) || "").trim();
      const byRepo = /* @__PURE__ */ new Map();
      for (const f of did.files) {
        const root = await repoOf(path2.dirname(f), runGit);
        if (!root) continue;
        if (!byRepo.has(root)) byRepo.set(root, []);
        byRepo.get(root).push(path2.join(real(existingDir(path2.dirname(f))), path2.basename(f)));
      }
      for (const [root, files] of byRepo) {
        const inside = files.filter((f) => f.startsWith(root + path2.sep) && fs2.existsSync(f));
        if (inside.length === 0) continue;
        const out = await runGit(["-C", root, "status", "--porcelain", "--untracked-files=all", "--", ...inside]);
        const n = count(out);
        if (n === 0) continue;
        mine.push(`${n} uncommitted file${n > 1 ? "s" : ""} in ${path2.basename(root)}`);
        reported.add(root);
      }
      const committed = /* @__PURE__ */ new Set();
      for (const d of did.commitDirs) {
        const root = await repoOf(d, runGit);
        if (root) committed.add(root);
      }
      for (const root of committed) {
        if (!await hasRemote(root)) continue;
        const out = await runGit(["-C", root, "log", "--format=%h", ...did.startedAt ? [`--since=${did.startedAt}`] : [], "HEAD", "--not", "--remotes"]);
        const n = count(out);
        if (n === 0) continue;
        mine.push(`${n} unpushed commit${n > 1 ? "s" : ""} in ${path2.basename(root)}`);
        reported.add(root);
      }
      if (did.worktreeRuns.size > 0) {
        const seen = new Set(reported);
        const runs = [...did.worktreeRuns.values()];
        for (const root of /* @__PURE__ */ new Set([...byRepo.keys(), ...committed])) {
          const out = await runGit(["-C", root, "worktree", "list", "--porcelain"]);
          const [main, ...linked] = (out || "").split(/\n\n/);
          for (const entry of linked) {
            const p = (/^worktree (.*)$/m.exec(entry) || [])[1];
            if (!p || seen.has(real(p))) continue;
            seen.add(real(p));
            const madeAt = worktreeMadeAt(p);
            if (!runs.some((r) => r.from <= madeAt && madeAt <= r.to + LATE_MS)) continue;
            const files = count(await runGit(["-C", p, "status", "--porcelain"]));
            const mainHead = /^HEAD (\w+)$/m.exec(main);
            const commits = count(await runGit(["-C", p, "log", "--format=%h", "HEAD", "--not", "--remotes", ...mainHead ? [mainHead[1]] : []]));
            const has = [];
            if (files > 0) has.push(`${files} uncommitted file${files > 1 ? "s" : ""}`);
            if (commits > 0) has.push(`${commits} ${await hasRemote(p) ? "unpushed" : "unmerged"} commit${commits > 1 ? "s" : ""}`);
            if (has.length > 0) mine.push(`worktree ${path2.basename(p)} has ${has.join(" and ")}`);
          }
        }
      }
      for (const url of did.prs) {
        const number = url.split("/").pop();
        const label = `PR #${number}`;
        const named = new RegExp(`(#|/pull/)${number}\\b`).test(reply);
        const out = await runGh(["pr", "view", url, "--json", "state,isDraft,reviewDecision,statusCheckRollup"]);
        let pr = null;
        try {
          pr = JSON.parse(out);
        } catch (_) {
        }
        if (!pr) {
          if (!named) mine.push(`couldn't check ${label}`);
        } else if (pr.state === "OPEN") {
          if (prWaitsOn(pr) === "other") others.push(`${label} waits on review or CI`);
          else if (!named) mine.push(`${label} is still open`);
        }
      }
      if (others.length > 0 && mine.every((m) => m.startsWith("worktree "))) return { on: "other", detail: others.join(", ") };
      if (mine.length > 0) return { on: "him", detail: [...mine, ...others].join(", ") };
      return null;
    }
    module2.exports = { leftOpen: leftOpen2, collect, prWaitsOn };
  }
});

// lib/handoff.js
var require_handoff = __commonJS({
  "lib/handoff.js"(exports2, module2) {
    var fs2 = require("fs");
    var os2 = require("os");
    var path2 = require("path");
    function handedOffAt2(sessionId) {
      if (typeof sessionId !== "string" || sessionId.length < 8) return 0;
      const dir = path2.join(os2.homedir(), ".claude-shared", "state", "handoffs", "acks");
      let at = 0;
      try {
        for (const name of fs2.readdirSync(dir)) {
          if (name.endsWith(`-${sessionId.slice(0, 8)}.json`)) at = Math.max(at, fs2.statSync(path2.join(dir, name)).mtimeMs);
        }
      } catch (_) {
      }
      return at;
    }
    module2.exports = { handedOffAt: handedOffAt2 };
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

// hook.js
var fs = require("fs");
var path = require("path");
var { execSync, execFile, spawn } = require("child_process");
var os = require("os");
var { setTimeout: sleep } = require("node:timers/promises");
var { pathToFileURL } = require("node:url");
var { claimHandled, eventPriority } = require_signals();
var { WIN_SOUND_EXIT } = require_sounds();
var {
  getStateDir,
  getSignalPath,
  getClickedPath,
  getClaimedPath
} = require_state_paths();
var { shouldNotify: checkShouldNotify } = require_stage_dedup();
var { buildClickMarkerPayload } = require_click_marker();
var { readAiTitle } = require_transcript_title();
var { snapshot: processSnapshot, walkUp } = require_process_tree();
var { findClaudePid } = require_claude_pid();
var { schemeForBinaryName, classifyBuild, detectSessionHost } = require_code_build();
var { classifyHookInput, extractQuestionText } = require_hook_input();
var { readTerminalNamesCache, lookupCustomName } = require_terminal_names();
var { isExecutable, normalizeEditorHost, readEditorHost, safeCliName } = require_mac_code_cli();
var { foreignHostApp } = require_mac_host_app();
var { shouldSkipForHost } = require_host_optout();
var { classifyStop, runningShells, savedAsks, pendingMail } = require_stop_classifier();
var { staleAt } = require_stale_waits();
var { leftOpen } = require_close_check();
var { allGone, openPeersIn } = require_peer_status();
var { handedOffAt } = require_handoff();
var { readTurnEntries } = require_transcript_turn();
var { readAttentionState, writeAttentionState, shouldNotifyTransition } = require_attention_state();
var { logTransition } = require_attention_log();
var SHELL_PROCESS_NAMES = /* @__PURE__ */ new Set([
  "bash.exe",
  "sh.exe",
  "zsh.exe",
  "pwsh.exe",
  "powershell.exe",
  "cmd.exe",
  "fish.exe",
  "wsl.exe",
  "nu.exe",
  // POSIX (no .exe), as reported by `ps -o comm=`. Includes the
  // login-shell '-' prefix variants.
  "bash",
  "-bash",
  "sh",
  "-sh",
  "zsh",
  "-zsh",
  "pwsh",
  "powershell",
  "fish",
  "-fish",
  "dash",
  "-dash",
  "ksh",
  "-ksh",
  "tcsh",
  "-tcsh",
  "csh",
  "-csh",
  "nu"
]);
var CONFIG_FILE = "claude-notifications-config.json";
var DEFAULT_HANDSHAKE_MS = 1200;
function shEsc(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}
function writeFileAtomic(p, data) {
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, p);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
    }
    throw err;
  }
}
var MAC_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"];
function findMacBinary(name) {
  for (const dir of MAC_BIN_DIRS) {
    const p = `${dir}/${name}`;
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch (_) {
    }
  }
  try {
    const stdout = execSync(`command -v ${name}`, {
      encoding: "utf8",
      timeout: 2e3,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return stdout || null;
  } catch (_) {
    return null;
  }
}
function buildHiddenPsArgv(tmpScript) {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const hideVbsPath = path.join(localAppData, "claude-notifications", "hide.vbs");
  const psTail = [
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-WindowStyle",
    "Hidden",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    tmpScript
  ];
  let useVbs = false;
  try {
    useVbs = fs.existsSync(hideVbsPath);
  } catch (_) {
    useVbs = false;
  }
  if (useVbs) {
    return ["/c", "start", '""', "/B", "wscript.exe", hideVbsPath, ...psTail];
  }
  return ["/c", "start", '""', "/B", ...psTail];
}
function xmlEsc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
(async () => {
  if (shouldSkipForHost(process.env)) process.exit(0);
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const projectName = path.basename(projectDir);
  let hookEvent = "waiting";
  let hookEventName = "";
  let dedupEventName = "";
  let hookMessage = "";
  let sessionId = "";
  let transcriptPath = "";
  let question = "";
  let toolName = "";
  let hookInput = {};
  const hookStartedAt = Date.now();
  try {
    const stdinData = fs.readFileSync(0, "utf8");
    const input = JSON.parse(stdinData);
    if (input && typeof input === "object") hookInput = input;
    hookMessage = typeof input.message === "string" ? input.message : "";
    sessionId = input.session_id || "";
    transcriptPath = typeof input.transcript_path === "string" ? input.transcript_path : "";
    const cls = classifyHookInput(input);
    if (cls.skip) process.exit(0);
    hookEvent = cls.event;
    hookEventName = cls.hookEventName;
    dedupEventName = cls.dedupEventName;
    toolName = typeof input.tool_name === "string" ? input.tool_name : "";
    const toolInput = input.tool_input && typeof input.tool_input === "object" ? input.tool_input : null;
    question = extractQuestionText(toolName, toolInput);
  } catch (_) {
  }
  const MAX_TITLE_LEN = 60;
  let aiTitle = "";
  if (transcriptPath) {
    const raw = readAiTitle(transcriptPath);
    if (raw) {
      aiTitle = raw.length > MAX_TITLE_LEN ? raw.slice(0, MAX_TITLE_LEN - 1) + "\u2026" : raw;
    }
  }
  const configPath = path.join(os.homedir(), ".claude", CONFIG_FILE);
  let config = { muted: false, soundEnabled: true, volume: 0.5 };
  try {
    if (fs.existsSync(configPath)) {
      config = { ...config, ...JSON.parse(fs.readFileSync(configPath, "utf8")) };
    }
  } catch (_) {
  }
  if (config.soundEnabled !== void 0 && !config.sounds) {
    config.sounds = { volume: Math.round((config.volume || 0.5) * 100) };
    config.events = {};
  }
  const isMuted = config.muted === true;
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
  const stateDir = getStateDir(workspaceRoot);
  fs.mkdirSync(stateDir, { recursive: true });
  const signalPath = getSignalPath(workspaceRoot);
  const claimPath = getClaimedPath(workspaceRoot);
  const clickedPath = getClickedPath(workspaceRoot);
  const snap = processSnapshot();
  const chain = walkUp(snap, process.pid);
  const sessionHost = detectSessionHost(chain, process.env);
  const pids = chain.map((n) => n.pid);
  const pidNames = {};
  for (const node of chain) {
    if (node.name) pidNames[String(node.pid)] = node.name;
  }
  let shellPid = 0;
  for (const node of chain) {
    if (!node.name) continue;
    const base = node.name.toLowerCase().replace(/^.*[/\\]/, "").replace(/^-/, "");
    if (SHELL_PROCESS_NAMES.has(base)) {
      shellPid = node.pid;
      break;
    }
  }
  const rawEvent = hookEventName.toLowerCase();
  if (sessionId && (rawEvent === "stop" || rawEvent === "permissionrequest" || rawEvent === "pretooluse")) {
    let next;
    if (rawEvent === "stop") {
      const entries = transcriptPath ? readTurnEntries(transcriptPath) : [];
      const before = readAttentionState(sessionId);
      const mail = pendingMail(entries, before && Array.isArray(before.mail) ? before.mail : []);
      const handedOff = handedOffAt(sessionId);
      const shells = runningShells(hookInput, before && before.shells);
      next = { openAsk: false, ask: "", asks: [], mail, shells, ...classifyStop(hookInput, entries, { mail, shells, declares: !!(before && before.declares), openAsk: !!(before && before.openAsk), asks: savedAsks(before), handedOff }) };
      if (next.reason === "peer" && await allGone(mail.map((m) => m.to))) {
        next = { ...next, state: "needs-you", reason: "peer-gone", detail: `${mail[mail.length - 1].to} closed without answering` };
      }
      const promptAt = entries.length > 0 ? Date.parse(entries[0].timestamp) : 0;
      if (next.reason === "said" && !next.elsewhere && !(handedOff > promptAt)) {
        next.staleAt = staleAt(hookStartedAt, next.detail);
        const { open, answered } = await openPeersIn(next.detail);
        next.peers = open;
        if (!answered) next.lookup = "failed";
      }
      if (next.state === "done" && transcriptPath) {
        const left = await leftOpen(transcriptPath, { since: handedOff, reply: hookInput.last_assistant_message }).catch(() => null);
        if (left) next = { ...next, state: left.on === "him" ? "needs-you" : "waiting", reason: left.on === "him" ? "left-open" : "pr", detail: left.detail.slice(0, 120) };
      }
    } else {
      next = question || toolName === "AskUserQuestion" ? { state: "needs-you", reason: "question", detail: question, openAsk: false, ask: "", asks: [] } : { state: "needs-you", reason: "permission", detail: toolName };
    }
    const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    const cwd = typeof hookInput.cwd === "string" ? hookInput.cwd : projectDir;
    const res = writeAttentionState(sessionId, {
      ...next,
      cwd,
      configDir,
      claudePid: findClaudePid(chain, configDir, sessionId),
      shellPid,
      transcriptPath
    }, { now: hookStartedAt });
    if (res.written) {
      logTransition({
        sessionId,
        previous: res.previous,
        next,
        event: hookEventName,
        cwd,
        transcriptPath,
        lastMessage: rawEvent === "stop" ? hookInput.last_assistant_message : "",
        now: hookStartedAt
      });
    }
    const stale = !res.written && res.previous && Date.parse(res.previous.updatedAt) > hookStartedAt;
    if (stale || !shouldNotifyTransition(res.previous, next)) {
      try {
        process.stderr.write(`claude-notifications: attention ${next.state}/${next.reason}${stale ? " (stale)" : ""}, no notification
`);
      } catch (_) {
      }
      process.exit(0);
    }
  }
  const dedup = checkShouldNotify(workspaceRoot, sessionId, hookEvent, dedupEventName || hookEventName);
  if (!dedup.notify) {
    process.exit(0);
  }
  const claimTag = sessionId && dedup.stageId ? `${sessionId}:${dedup.stageId}` : "";
  try {
    const tip = chain.length > 0 ? chain[chain.length - 1] : null;
    const tipDesc = tip ? `pid=${tip.pid} name=${tip.name || "?"}` : "empty-chain";
    process.stderr.write(
      `claude-notifications: chain depth=${chain.length} source=${snap.source} shellPid=${shellPid || "none"} tip=${tipDesc} host=${sessionHost}
`
    );
  } catch (_) {
  }
  const customName = lookupCustomName(
    readTerminalNamesCache(workspaceRoot),
    { shellPid, pids },
    { aiTitle, project: projectName }
  );
  let shouldWriteSignal = true;
  try {
    const existing = JSON.parse(fs.readFileSync(signalPath, "utf8"));
    if (existing.timestamp && Date.now() - existing.timestamp < DEFAULT_HANDSHAKE_MS + 1e3 && eventPriority(existing.event) > eventPriority(hookEvent)) {
      shouldWriteSignal = false;
    }
  } catch (_) {
  }
  if (shouldWriteSignal) {
    const signalPayload = {
      version: 2,
      event: hookEvent,
      hookEventName,
      hookMessage,
      question: question || void 0,
      customName: customName || void 0,
      sessionId,
      stageId: dedup.stageId || void 0,
      project: projectName,
      projectDir,
      workspaceRoot,
      pids,
      pidNames,
      shellPid: shellPid || void 0,
      pidChainSource: snap.source,
      state: "pending",
      aiTitle,
      timestamp: Date.now()
    };
    try {
      writeFileAtomic(signalPath, JSON.stringify(signalPayload, null, 2));
    } catch (_) {
    }
  }
  if (isMuted) process.exit(0);
  const eventConfig = config.events && config.events[hookEvent] || "Sound + Notification";
  if (eventConfig === "Nothing") process.exit(0);
  const shouldPlaySound = eventConfig === "Sound + Notification" || eventConfig === "Sound only";
  const shouldNotify = eventConfig === "Sound + Notification" || eventConfig === "Notification only";
  const eventMessages = {
    completed: { title: "Claude Code \u2014 Done", message: `Task completed in: ${projectName}`, sound: "task-complete" },
    waiting: { title: "Claude Code", message: `Waiting for your response in: ${projectName}`, sound: "notification" }
  };
  const eventInfo = { ...eventMessages[hookEvent] || eventMessages.waiting };
  if (hookEvent === "waiting" && question) {
    eventInfo.message = `Question in ${projectName}: ${question}`;
  }
  const bannerLabel = customName || aiTitle;
  const handshakeMs = config.handshakeMs || DEFAULT_HANDSHAKE_MS;
  await sleep(handshakeMs);
  try {
    const onDisk = JSON.parse(fs.readFileSync(signalPath, "utf8"));
    if (onDisk.event && eventPriority(onDisk.event) > eventPriority(hookEvent)) {
      process.exit(0);
    }
  } catch (_) {
    process.exit(0);
  }
  if (!claimHandled(claimPath, { tag: claimTag })) {
    process.exit(0);
  }
  try {
    const onDisk = JSON.parse(fs.readFileSync(signalPath, "utf8"));
    onDisk.state = "fired";
    writeFileAtomic(signalPath, JSON.stringify(onDisk, null, 2));
  } catch (_) {
  }
  if (shouldPlaySound) {
    const soundPath = config.sounds && config.sounds[hookEvent];
    const rawVolume = config.sounds && config.sounds.volume != null ? config.sounds.volume : 50;
    const volume = Math.max(0, Math.min(100, Number(rawVolume) || 0));
    const fileToPlay = soundPath || path.join(path.dirname(__filename), "sounds", `${eventInfo.sound}.wav`);
    if (volume > 0 && fs.existsSync(fileToPlay)) {
      try {
        if (process.platform === "darwin") {
          const vol = (volume / 100).toFixed(3);
          const child = spawn("afplay", ["-v", vol, fileToPlay], {
            detached: true,
            stdio: "ignore"
          });
          child.unref();
        } else if (process.platform === "win32") {
          const fileUri = pathToFileURL(fileToPlay);
          const vol = (volume / 100).toFixed(3);
          const psCmd = `
            try {
              Add-Type -AssemblyName PresentationCore -ErrorAction Stop
              $p = New-Object System.Windows.Media.MediaPlayer
              $p.Open([System.Uri]'${fileUri}')
              $p.Volume = ${vol}
              $deadline = (Get-Date).AddSeconds(3)
              while (-not $p.NaturalDuration.HasTimeSpan -and (Get-Date) -lt $deadline) {
                Start-Sleep -Milliseconds 20
              }
              if ($p.NaturalDuration.HasTimeSpan) {
                $ms = [int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + 150
              } else { $ms = 1500 }
              $p.Play()
              Start-Sleep -Milliseconds $ms
              $p.Close()
            } catch {
              try { (New-Object System.Media.SoundPlayer '${fileToPlay.replace(/'/g, "''")}').PlaySync() } catch {}
            }`.trim();
          const tmpSoundScript = path.join(os.tmpdir(), `claude-sound-${Date.now()}-${process.pid}.ps1`);
          const soundCleanup = `
try {} finally { Remove-Item -LiteralPath '${tmpSoundScript.replace(/'/g, "''")}' -Force -ErrorAction SilentlyContinue }
${WIN_SOUND_EXIT}`;
          fs.writeFileSync(tmpSoundScript, "\uFEFF" + psCmd + soundCleanup, "utf8");
          const child = spawn("cmd.exe", buildHiddenPsArgv(tmpSoundScript), {
            detached: true,
            stdio: "ignore",
            windowsHide: true
          });
          child.unref();
        } else {
          const paVol = String(Math.round(volume / 100 * 65536));
          const child = spawn("sh", ["-c", `paplay --volume=${paVol} '${fileToPlay.replace(/'/g, "'\\''")}' || aplay '${fileToPlay.replace(/'/g, "'\\''")}'`], {
            detached: true,
            stdio: "ignore"
          });
          child.unref();
        }
      } catch (_) {
      }
    }
  }
  if (!shouldNotify) process.exit(0);
  function findCodeCli(host) {
    if (host) {
      if (isExecutable(host.codeCliPath)) return host.codeCliPath;
      const cliName = safeCliName(host.cliName);
      if (cliName) return findMacBinary(cliName);
      return null;
    }
    return findMacBinary("code") || "code";
  }
  if (process.platform === "darwin") {
    const macHost = readEditorHost(workspaceRoot) || normalizeEditorHost(config.macOS);
    const codeCli = findCodeCli(macHost);
    const tnBinary = findMacBinary("terminal-notifier");
    if (tnBinary) {
      try {
        const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
        const hostApp = foreignHostApp(chain, findClaudePid(chain, configDir, sessionId));
        let executeCmd;
        if (hostApp) {
          executeCmd = `/usr/bin/open -a ${shEsc(hostApp)}`;
        } else {
          const clickPayload = buildClickMarkerPayload({
            sessionId,
            pids,
            shellPid,
            workspaceRoot,
            projectDir,
            event: hookEvent,
            project: projectName,
            aiTitle,
            host: sessionHost
          });
          const clickedTmpPath = `${clickedPath}.tmp.${process.pid}.${Date.now()}`;
          const writeClickMarker = `/usr/bin/printf '%s' ${shEsc(clickPayload)} > ${shEsc(clickedTmpPath)} && /bin/mv -f ${shEsc(clickedTmpPath)} ${shEsc(clickedPath)}`;
          executeCmd = codeCli ? `${writeClickMarker} && ${shEsc(codeCli)} ${shEsc(workspaceRoot)}` : writeClickMarker;
        }
        try {
          process.stderr.write(`claude-notifications: banner click \u2192 ${hostApp || "editor workspace"}
`);
        } catch (_) {
        }
        const notifierArgs = [
          "-title",
          eventInfo.title,
          "-message",
          eventInfo.message,
          "-execute",
          executeCmd,
          "-group",
          `claude-${projectName}`
        ];
        if (bannerLabel) {
          notifierArgs.splice(2, 0, "-subtitle", bannerLabel);
        }
        const child = spawn(tnBinary, notifierArgs, { detached: true, stdio: "ignore" });
        child.unref();
      } catch (_) {
      }
    } else {
      try {
        const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const osaTitle = bannerLabel ? `${eventInfo.title} \u2014 ${bannerLabel}` : eventInfo.title;
        const script = `display notification "${esc(eventInfo.message)}" with title "${esc(osaTitle)}"`;
        const child = spawn("osascript", ["-e", script], { detached: true, stdio: "ignore" });
        child.unref();
      } catch (_) {
      }
    }
  } else if (process.platform === "win32") {
    const tmpScript = path.join(os.tmpdir(), `claude-notif-${Date.now()}-${process.pid}.ps1`);
    const titleLine = bannerLabel ? `    <text>${xmlEsc(bannerLabel)}</text>` : "";
    const clickMarkerJson = buildClickMarkerPayload({
      sessionId,
      pids,
      shellPid,
      workspaceRoot,
      projectDir,
      event: hookEvent,
      project: projectName,
      aiTitle,
      host: sessionHost
    });
    const clickMarkerB64 = Buffer.from(clickMarkerJson, "utf8").toString("base64");
    let launchScheme = "vscode";
    for (const node of chain) {
      if (node && node.name && classifyBuild(node.name)) {
        launchScheme = schemeForBinaryName(node.name);
        break;
      }
    }
    const toastLaunchUri = `${launchScheme}://dimokol.claude-notifications/click?marker=${encodeURIComponent(clickMarkerB64)}`;
    const psScriptBody = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$template = @"
<toast activationType="protocol" launch="${xmlEsc(toastLaunchUri)}" duration="long">
  <visual><binding template="ToastGeneric">
    <text>${xmlEsc(eventInfo.title)}</text>
${titleLine}
    <text>${xmlEsc(eventInfo.message)}</text>
  </binding></visual>
  <audio src="ms-winsoundevent:Notification.Default" silent="true" />
</toast>
"@
try {
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml($template)
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("Microsoft.Windows.Shell.RunDialog").Show($toast)
  Start-Sleep -Milliseconds 250
} finally {
  Remove-Item -LiteralPath '${tmpScript.replace(/'/g, "''")}' -Force -ErrorAction SilentlyContinue
}
`;
    try {
      fs.writeFileSync(tmpScript, "\uFEFF" + psScriptBody, "utf8");
      const child = spawn("cmd.exe", buildHiddenPsArgv(tmpScript), {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      child.unref();
    } catch (_) {
      try {
        fs.unlinkSync(tmpScript);
      } catch (_2) {
      }
    }
  } else {
    try {
      const child = spawn("notify-send", [
        eventInfo.title,
        eventInfo.message,
        "--app-name=Claude Code",
        "--expire-time=15000"
      ], { detached: true, stdio: "ignore" });
      child.unref();
    } catch (_) {
    }
  }
  process.exit(0);
})();
