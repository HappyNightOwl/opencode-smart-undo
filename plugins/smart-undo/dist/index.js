// @bun
// src/state.ts
import fs from "fs/promises";
import os2 from "os";
import path2 from "path";

// node_modules/xdg-basedir/index.js
import os from "os";
import path from "path";
var homeDirectory = os.homedir();
var { env } = process;
var xdgData = env.XDG_DATA_HOME || (homeDirectory ? path.join(homeDirectory, ".local", "share") : undefined);
var xdgConfig = env.XDG_CONFIG_HOME || (homeDirectory ? path.join(homeDirectory, ".config") : undefined);
var xdgState = env.XDG_STATE_HOME || (homeDirectory ? path.join(homeDirectory, ".local", "state") : undefined);
var xdgCache = env.XDG_CACHE_HOME || (homeDirectory ? path.join(homeDirectory, ".cache") : undefined);
var xdgRuntime = env.XDG_RUNTIME_DIR || undefined;
var xdgDataDirectories = (env.XDG_DATA_DIRS || "/usr/local/share/:/usr/share/").split(":");
if (xdgData) {
  xdgDataDirectories.unshift(xdgData);
}
var xdgConfigDirectories = (env.XDG_CONFIG_DIRS || "/etc/xdg").split(":");
if (xdgConfig) {
  xdgConfigDirectories.unshift(xdgConfig);
}

// src/state.ts
function getDefaultStateFilePath() {
  const dataDir = xdgData ? path2.join(xdgData, "opencode") : path2.join(os2.homedir(), ".opencode");
  return path2.join(dataDir, "smart-undo-state.json");
}
function isWriteOp(op) {
  return op.type === "write";
}
function isApplyPatchOp(op) {
  return op.type === "apply_patch";
}
function getOpContentSize(op) {
  if (isWriteOp(op)) {
    return op.after.length;
  }
  if (isApplyPatchOp(op)) {
    return op.changes.reduce((sum, change) => {
      return sum + (change.after?.length ?? 0);
    }, 0);
  }
  return 0;
}

class StateStore {
  retentionDays;
  maxFileSize;
  stateFilePath;
  constructor(options = {}) {
    this.retentionDays = options.retentionDays ?? 7;
    this.maxFileSize = options.maxFileSize ?? 1048576;
    this.stateFilePath = options.stateFilePath ?? getDefaultStateFilePath();
  }
  async load() {
    const dir = path2.dirname(this.stateFilePath);
    await fs.mkdir(dir, { recursive: true });
    let raw;
    try {
      raw = await fs.readFile(this.stateFilePath, "utf-8");
    } catch (err) {
      if (isNodeError(err) && err.code === "ENOENT") {
        return { sessions: {} };
      }
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      if (!(err instanceof Error)) {
        throw err;
      }
      const timestamp = Date.now();
      const corruptedPath = path2.join(dir, `.corrupted-${timestamp}`);
      await fs.rename(this.stateFilePath, corruptedPath);
      return { sessions: {} };
    }
    if (!parsed || typeof parsed !== "object" || !parsed.sessions) {
      const timestamp = Date.now();
      const corruptedPath = path2.join(dir, `.corrupted-${timestamp}`);
      await fs.rename(this.stateFilePath, corruptedPath);
      return { sessions: {} };
    }
    const cutoff = Date.now() - this.retentionDays * 86400000;
    const cleanedSessions = {};
    for (const [sessionID, session] of Object.entries(parsed.sessions)) {
      if (session.updatedAt >= cutoff) {
        cleanedSessions[sessionID] = session;
      }
    }
    return { sessions: cleanedSessions };
  }
  async save(state) {
    const dir = path2.dirname(this.stateFilePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.stateFilePath}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), "utf-8");
    await fs.rename(tmpPath, this.stateFilePath);
  }
  async recordOp(sessionID, op) {
    if ((isWriteOp(op) || isApplyPatchOp(op)) && getOpContentSize(op) > this.maxFileSize) {
      return;
    }
    const state = await this.load();
    if (!state.sessions[sessionID]) {
      state.sessions[sessionID] = { ops: [], updatedAt: Date.now() };
    }
    state.sessions[sessionID].ops.push(op);
    state.sessions[sessionID].updatedAt = Date.now();
    await this.save(state);
  }
  async clearSession(sessionID) {
    const state = await this.load();
    delete state.sessions[sessionID];
    await this.save(state);
  }
  async getSession(sessionID) {
    const state = await this.load();
    return state.sessions[sessionID];
  }
  getStateFilePath() {
    return this.stateFilePath;
  }
}
function createStateStore(options) {
  return new StateStore(options);
}
function isNodeError(err) {
  return err instanceof Error && "code" in err;
}

// src/tracking.ts
import fs2 from "fs/promises";
function createTrackingHooks(state, options = {}) {
  const maxFileSize = options.maxFileSize ?? 1048576;
  const pendingBefore = new Map;
  const pendingPatchBefore = new Map;
  return {
    "tool.execute.before": async (input, output) => {
      if (input.tool === "apply_patch") {
        const patchText = output.args?.patchText;
        if (!patchText || typeof patchText !== "string") {
          return;
        }
        const filePaths = extractFilePathsFromPatch(patchText);
        if (filePaths.length === 0)
          return;
        const beforeMap = new Map;
        for (const filePath2 of filePaths) {
          if (filePath2 === "/dev/null")
            continue;
          const content = await safeReadFile(filePath2);
          if (content !== null && content.length > maxFileSize) {
            continue;
          }
          beforeMap.set(filePath2, content);
        }
        pendingPatchBefore.set(input.callID, beforeMap);
        return;
      }
      if (input.tool !== "write" && input.tool !== "edit") {
        return;
      }
      const filePath = output.args.filePath;
      if (typeof filePath !== "string") {
        return;
      }
      const before = await safeReadFile(filePath);
      if (before !== null && before.length > maxFileSize) {
        pendingBefore.set(input.callID, {
          filePath,
          before: null,
          oldString: output.args.oldString,
          newString: output.args.newString,
          replaceAll: output.args.replaceAll,
          _skipped: true
        });
        return;
      }
      pendingBefore.set(input.callID, {
        filePath,
        before,
        oldString: output.args.oldString,
        newString: output.args.newString,
        replaceAll: output.args.replaceAll
      });
    },
    "tool.execute.after": async (input, output) => {
      if (input.tool === "apply_patch") {
        const patchText = input.args?.patchText;
        if (!patchText || typeof patchText !== "string") {
          pendingPatchBefore.delete(input.callID);
          return;
        }
        const operations = parsePatchOperations(patchText);
        if (operations.length === 0) {
          pendingPatchBefore.delete(input.callID);
          return;
        }
        const beforeMap = pendingPatchBefore.get(input.callID) ?? new Map;
        const changes = [];
        for (const op of operations) {
          let after = null;
          if (op.opType !== "delete") {
            const readPath = op.movePath ?? op.filePath;
            const content = await safeReadFile(readPath);
            if (content !== null && content.length > maxFileSize) {
              continue;
            }
            after = content;
          }
          const change = {
            filePath: op.filePath,
            before: beforeMap.get(op.filePath) ?? null,
            after,
            opType: op.opType
          };
          if (op.movePath !== undefined) {
            change.movePath = op.movePath;
          }
          changes.push(change);
        }
        if (changes.length === 0) {
          pendingPatchBefore.delete(input.callID);
          return;
        }
        const patchOp = {
          type: "apply_patch",
          changes
        };
        await state.recordOp(input.sessionID, patchOp);
        pendingPatchBefore.delete(input.callID);
        return;
      }
      if (input.tool !== "write" && input.tool !== "edit") {
        return;
      }
      const filePath = input.args.filePath;
      if (typeof filePath !== "string") {
        pendingBefore.delete(input.callID);
        return;
      }
      const pending = pendingBefore.get(input.callID);
      if (pending?._skipped && input.tool === "write") {
        pendingBefore.delete(input.callID);
        return;
      }
      if (input.tool === "write") {
        const op = {
          type: "write",
          filePath,
          before: pending?.before ?? null,
          after: input.args.content
        };
        await state.recordOp(input.sessionID, op);
      } else if (input.tool === "edit") {
        const op = {
          type: "edit",
          filePath,
          old: input.args.oldString,
          new: input.args.newString,
          replaceAll: input.args.replaceAll ?? false
        };
        await state.recordOp(input.sessionID, op);
      }
      pendingBefore.delete(input.callID);
    }
  };
}
async function safeReadFile(filePath) {
  try {
    return await fs2.readFile(filePath, "utf-8");
  } catch (err) {
    if (err instanceof Error) {
      return null;
    }
    throw err;
  }
}
function extractFilePathsFromPatch(patchText) {
  const paths = new Set;
  let match;
  const pppRegex = /^\+\+\+ (?:b\/)?(.+)$/gm;
  while ((match = pppRegex.exec(patchText)) !== null) {
    const p = match[1];
    if (p && p !== "/dev/null") {
      paths.add(p);
    }
  }
  const dashesRegex = /^--- (?:a\/)?(.+)$/gm;
  while ((match = dashesRegex.exec(patchText)) !== null) {
    const p = match[1];
    if (p && p !== "/dev/null") {
      paths.add(p);
    }
  }
  return Array.from(paths);
}
function parsePatchOperations(patchText) {
  const lines = patchText.split(`
`);
  const operations = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined || !line.startsWith("--- ")) {
      i++;
      continue;
    }
    const oldLine = line;
    const oldPath = oldLine === "--- /dev/null" ? "/dev/null" : oldLine.replace(/^--- (?:a\/)?(.+)$/, "$1");
    i++;
    const nextLine = lines[i];
    if (nextLine === undefined || !nextLine.startsWith("+++ ")) {
      continue;
    }
    const newLine = nextLine;
    const newPath = newLine === "+++ /dev/null" ? "/dev/null" : newLine.replace(/^\+\+\+ (?:b\/)?(.+)$/, "$1");
    let opType;
    let movePath;
    if (oldPath === "/dev/null") {
      opType = "add";
    } else if (newPath === "/dev/null") {
      opType = "delete";
    } else if (oldPath === newPath) {
      opType = "update";
    } else {
      opType = "move";
      movePath = newPath;
    }
    const filePath = oldPath === "/dev/null" ? newPath : oldPath;
    const op = { filePath, opType };
    if (movePath !== undefined) {
      op.movePath = movePath;
    }
    operations.push(op);
    i++;
  }
  return operations;
}

// src/undo.ts
import fs3 from "fs/promises";
async function reverseOps(state, sessionID, maxFileSize = 1048576) {
  const session = await state.getSession(sessionID);
  if (!session || session.ops.length === 0) {
    return {
      reversed: 0,
      skipped: 0,
      errors: [],
      summary: "No operations to undo."
    };
  }
  let reversed = 0;
  let skipped = 0;
  const errors = [];
  for (let i = session.ops.length - 1;i >= 0; i--) {
    const op = session.ops[i];
    if (op === undefined)
      continue;
    try {
      if (op.type === "edit") {
        const result = await reverseEditOp(op, maxFileSize);
        if (result === "reversed")
          reversed++;
        else if (result === "skipped")
          skipped++;
      } else if (op.type === "write") {
        const result = await reverseWriteOp(op, maxFileSize);
        if (result === "reversed")
          reversed++;
        else if (result === "skipped")
          skipped++;
      } else if (op.type === "apply_patch") {
        const result = await reverseApplyPatchOp(op, maxFileSize);
        reversed += result.reversed;
        skipped += result.skipped;
        errors.push(...result.errors);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Error reversing op at index ${i}: ${message}`);
      skipped++;
    }
  }
  await state.clearSession(sessionID);
  const summary = `Smart undo: reversed ${reversed} operations, skipped ${skipped} (user-modified or missing).`;
  return { reversed, skipped, errors, summary };
}
async function reverseEditOp(op, maxFileSize) {
  if (op.new.length === 0) {
    return "skipped";
  }
  const current = await safeReadFile2(op.filePath);
  if (current === null) {
    return "skipped";
  }
  if (!current.includes(op.new)) {
    return "skipped";
  }
  const restored = op.replaceAll ? current.split(op.new).join(op.old) : current.replace(op.new, op.old);
  if (restored.length > maxFileSize) {
    return "skipped";
  }
  await fs3.writeFile(op.filePath, restored, "utf-8");
  return "reversed";
}
async function reverseWriteOp(op, maxFileSize) {
  const current = await safeReadFile2(op.filePath);
  if (current === null) {
    return "skipped";
  }
  if (current !== op.after) {
    return "skipped";
  }
  if (op.before !== null) {
    if (op.before.length > maxFileSize) {
      return "skipped";
    }
    await fs3.writeFile(op.filePath, op.before, "utf-8");
  } else {
    await fs3.unlink(op.filePath);
  }
  return "reversed";
}
async function reverseApplyPatchOp(op, maxFileSize) {
  let reversed = 0;
  let skipped = 0;
  const errors = [];
  for (let j = op.changes.length - 1;j >= 0; j--) {
    const change = op.changes[j];
    if (change === undefined)
      continue;
    try {
      const result = await reverseApplyPatchChange(change, maxFileSize);
      if (result === "reversed")
        reversed++;
      else if (result === "skipped")
        skipped++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Error reversing change for ${change.filePath}: ${message}`);
      skipped++;
    }
  }
  return { reversed, skipped, errors };
}
async function safeReadFile2(filePath) {
  try {
    return await fs3.readFile(filePath, "utf-8");
  } catch (err) {
    if (err instanceof Error) {
      return null;
    }
    throw err;
  }
}
async function fileExists(filePath) {
  try {
    await fs3.access(filePath);
    return true;
  } catch (err) {
    if (err instanceof Error) {
      return false;
    }
    throw err;
  }
}
async function reverseApplyPatchChange(change, maxFileSize) {
  switch (change.opType) {
    case "update": {
      const current = await safeReadFile2(change.filePath);
      if (current === null) {
        return "skipped";
      }
      if (current !== change.after) {
        return "skipped";
      }
      if (change.before !== null) {
        if (change.before.length > maxFileSize) {
          return "skipped";
        }
        await fs3.writeFile(change.filePath, change.before, "utf-8");
        return "reversed";
      }
      return "skipped";
    }
    case "add": {
      const current = await safeReadFile2(change.filePath);
      if (current === null) {
        return "skipped";
      }
      if (current !== change.after) {
        return "skipped";
      }
      await fs3.unlink(change.filePath);
      return "reversed";
    }
    case "delete": {
      if (await fileExists(change.filePath)) {
        return "skipped";
      }
      if (change.before !== null) {
        if (change.before.length > maxFileSize) {
          return "skipped";
        }
        await fs3.writeFile(change.filePath, change.before, "utf-8");
        return "reversed";
      }
      return "skipped";
    }
    case "move": {
      if (change.movePath === undefined) {
        return "skipped";
      }
      const currentAtMovePath = await safeReadFile2(change.movePath);
      if (currentAtMovePath === null) {
        return "skipped";
      }
      if (currentAtMovePath !== change.after) {
        return "skipped";
      }
      if (change.before !== null) {
        if (change.before.length > maxFileSize) {
          return "skipped";
        }
        await fs3.writeFile(change.filePath, change.before, "utf-8");
      }
      await fs3.unlink(change.movePath);
      return "reversed";
    }
  }
}

// src/index.ts
function parseStateStoreOptions(options) {
  if (!options) {
    return {};
  }
  const result = {};
  if (typeof options.retentionDays === "number") {
    result.retentionDays = options.retentionDays;
  }
  if (typeof options.maxFileSize === "number") {
    result.maxFileSize = options.maxFileSize;
  }
  if (typeof options.stateFilePath === "string") {
    result.stateFilePath = options.stateFilePath;
  }
  return result;
}
var plugin = {
  id: "smart-undo",
  async server(input, options) {
    const state = createStateStore(parseStateStoreOptions(options));
    const trackingHooks = createTrackingHooks(state, options);
    return {
      ...trackingHooks,
      "command.execute.before": async (input2, output) => {
        if (input2.command !== "smart-undo") {
          return;
        }
        const maxFileSize = typeof options?.maxFileSize === "number" ? options.maxFileSize : undefined;
        const result = await reverseOps(state, input2.sessionID, maxFileSize);
        output.parts.length = 0;
        output.parts.push({
          id: input2.sessionID,
          sessionID: input2.sessionID,
          messageID: input2.sessionID,
          type: "text",
          text: result.summary
        });
      }
    };
  }
};
var src_default = plugin;
export {
  src_default as default
};
