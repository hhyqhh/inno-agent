import { createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { readdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const ELECTRON_LOG_DEFAULTS = {
  prefix: "electron",
  maxBytesPerFile: 10 * 1024 * 1024, // 10 MiB
  maxTotalBytes: 50 * 1024 * 1024, // 50 MiB
  retentionDays: 14,
};

const REDACTED = "[REDACTED]";
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const SECRET_RULES = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (_m, scheme) => `${scheme} ${REDACTED}`],
  [/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, REDACTED],
  [/\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED],
  [/\b(x-api-key|api-key|authorization|proxy-authorization)\s*[:=]\s*(?!\[REDACTED\])[^\s"',;}\]]{8,}/gi, (_m, key) => `${key}: ${REDACTED}`],
  [/([?&;,\s])(api[_-]?key|access[_-]?token|refresh[_-]?token|app[_-]?secret|client[_-]?secret|token|secret|password|key)=(?!\[REDACTED\])([^&\s"',;}\]]{6,})/gi, (_m, prefix, key) => `${prefix}${key}=${REDACTED}`],
];

function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Redact secrets and local OS home directory paths from free-form text
 * (used both by the Electron file logger and crash/startup error dialogs).
 */
export function redactDesktopText(text, homeDir = homedir()) {
  if (!text || typeof text !== "string") return "";
  let out = text;
  const normalizedHome = (homeDir || "").replace(/[\\/]+$/, "");
  if (normalizedHome.length >= 2) {
    const variants = new Set([normalizedHome]);
    if (normalizedHome.includes("\\")) {
      variants.add(normalizedHome.replaceAll("\\", "\\\\"));
      variants.add(normalizedHome.replaceAll("\\", "/"));
    }
    for (const variant of variants) {
      if (!out.includes(variant)) continue;
      const re = new RegExp(`${escapeRegExp(variant)}(?=[\\\\/"'\\s,:;)}\\]\\n\\r]|$)`, "g");
      out = out.replace(re, "~");
    }
  }
  for (const [pattern, replacement] of SECRET_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function buildFileRegex(prefix) {
  return new RegExp(`^${escapeRegExp(prefix)}-(\\d{4}-\\d{2}-\\d{2})(?:\\.(\\d+))?\\.log$`);
}

function formatErr(err) {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return err;
}

async function sweepLogs(dir, prefix, today, retentionDays, maxTotalBytes, activeFileName) {
  const fileRe = buildFileRegex(prefix);
  const refMs = Date.parse(`${today}T00:00:00.000Z`);
  const cutoffMs = retentionDays > 0 && Number.isFinite(refMs) ? refMs - retentionDays * MS_PER_DAY : -Infinity;
  const remaining = [];

  try {
    const entries = await readdir(dir);
    for (const name of entries) {
      const match = fileRe.exec(name);
      if (!match) continue;
      const fileMs = Date.parse(`${match[1]}T00:00:00.000Z`);
      if (Number.isFinite(fileMs) && fileMs < cutoffMs) {
        await unlink(join(dir, name)).catch(() => undefined);
        continue;
      }
      try {
        const info = await stat(join(dir, name));
        if (info.isFile()) {
          remaining.push({
            name,
            date: match[1],
            shard: match[2] ? Number.parseInt(match[2], 10) : 0,
            size: info.size,
          });
        }
      } catch {
        // Vanished concurrently.
      }
    }
  } catch {
    return;
  }

  if (maxTotalBytes <= 0) return;
  let total = remaining.reduce((sum, item) => sum + item.size, 0);
  if (total <= maxTotalBytes) return;

  remaining.sort((a, b) => a.date.localeCompare(b.date) || a.shard - b.shard);
  for (const file of remaining) {
    if (total <= maxTotalBytes) break;
    if (file.name === activeFileName) continue;
    try {
      await unlink(join(dir, file.name));
      total -= file.size;
    } catch {
      // Best-effort sweep.
    }
  }
}

/**
 * Lightweight JSON-lines rotating file logger for the Electron desktop host.
 * Writes lazily on first log call to `<logDir>/electron-YYYY-MM-DD[.N].log`
 * with 10 MiB/file, 50 MiB total quota, and 14-day retention by default.
 */
export function createDesktopLogger({
  logDir = join(homedir(), ".innoagent-base", "data", "log"),
  prefix = ELECTRON_LOG_DEFAULTS.prefix,
  maxBytesPerFile = ELECTRON_LOG_DEFAULTS.maxBytesPerFile,
  maxTotalBytes = ELECTRON_LOG_DEFAULTS.maxTotalBytes,
  retentionDays = ELECTRON_LOG_DEFAULTS.retentionDays,
  mirrorToConsole = false,
  now = () => new Date(),
  homeDir = homedir(),
} = {}) {
  let stream = null;
  let currentDate = "";
  let currentShard = 0;
  let currentBytes = 0;

  function fileNameFor(date, shard) {
    return shard === 0 ? `${prefix}-${date}.log` : `${prefix}-${date}.${shard}.log`;
  }

  function findInitialShard(date) {
    let shard = 0;
    while (shard < 10_000) {
      const fullPath = join(logDir, fileNameFor(date, shard));
      if (!existsSync(fullPath)) return { shard, existingBytes: 0 };
      try {
        const size = statSync(fullPath).size;
        if (maxBytesPerFile <= 0 || size < maxBytesPerFile) return { shard, existingBytes: size };
      } catch {
        return { shard, existingBytes: 0 };
      }
      shard += 1;
    }
    return { shard, existingBytes: 0 };
  }

  function openShard(date, shard, existingBytes) {
    if (stream) {
      try { stream.end(); } catch { /* ignore */ }
      stream = null;
    }
    try {
      if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
    } catch {
      return false;
    }
    const fileName = fileNameFor(date, shard);
    currentDate = date;
    currentShard = shard;
    currentBytes = existingBytes;
    const next = createWriteStream(join(logDir, fileName), { flags: "a" });
    next.on("error", () => {
      if (stream === next) {
        stream = null;
        currentDate = "";
        currentBytes = 0;
      }
    });
    stream = next;
    void sweepLogs(logDir, prefix, date, retentionDays, maxTotalBytes, fileName);
    return true;
  }

  function write(level, msg, meta) {
    const dt = now();
    const date = dt.toISOString().slice(0, 10);
    const payload = {
      time: dt.toISOString(),
      level,
      module: "electron",
      pid: process.pid,
      ...(meta && typeof meta === "object"
        ? Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, v instanceof Error ? formatErr(v) : v]))
        : {}),
      msg,
    };
    let line;
    try {
      line = `${redactDesktopText(JSON.stringify(payload), homeDir)}\n`;
    } catch {
      line = `${redactDesktopText(JSON.stringify({ time: dt.toISOString(), level, module: "electron", msg: String(msg) }), homeDir)}\n`;
    }

    if (mirrorToConsole) {
      if (level === "error") console.error(`[electron] ${msg}`);
      else if (level === "warn") console.warn(`[electron] ${msg}`);
      else console.log(`[electron] ${msg}`);
    }

    const bytes = Buffer.byteLength(line, "utf8");
    if (!stream || currentDate !== date) {
      const { shard, existingBytes } = findInitialShard(date);
      if (!openShard(date, shard, existingBytes)) return;
    } else if (maxBytesPerFile > 0 && currentBytes > 0 && currentBytes + bytes > maxBytesPerFile) {
      if (!openShard(date, currentShard + 1, 0)) return;
    }
    try {
      currentBytes += bytes;
      stream.write(line);
    } catch {
      stream = null;
      currentDate = "";
      currentBytes = 0;
    }
  }

  function flush() {
    if (!stream) return Promise.resolve();
    const active = stream;
    stream = null;
    currentDate = "";
    currentBytes = 0;
    return new Promise((resolve) => active.end(() => resolve()));
  }

  return {
    info: (msg, meta) => write("info", msg, meta),
    warn: (msg, meta) => write("warn", msg, meta),
    error: (msg, meta) => write("error", msg, meta),
    flush,
  };
}
