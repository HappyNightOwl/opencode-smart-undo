import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import {
  StateStore,
  createStateStore,
  type WriteOp,
  type EditOp,
  type ApplyPatchOp,
  type State,
} from "./state"

describe("StateStore", () => {
  let tmpDir: string
  let stateFilePath: string

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "smart-undo-test-"))
    stateFilePath = path.join(tmpDir, "state.json")
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  // -------------------------------------------------------------------------
  // load() — missing file
  // -------------------------------------------------------------------------
  it("load() returns empty State when file does not exist", async () => {
    const store = new StateStore({ stateFilePath })
    const state = await store.load()
    expect(state).toEqual({ sessions: {} })
  })

  // -------------------------------------------------------------------------
  // save() + load() — round-trip
  // -------------------------------------------------------------------------
  it("save() then load() round-trips correctly", async () => {
    const store = new StateStore({ stateFilePath })
    const writeOp: WriteOp = {
      type: "write",
      filePath: "/foo/bar.txt",
      before: null,
      after: "hello",
    }
    const editOp: EditOp = {
      type: "edit",
      filePath: "/foo/baz.txt",
      old: "old",
      new: "new",
      replaceAll: false,
    }
    const patchOp: ApplyPatchOp = {
      type: "apply_patch",
      changes: [
        {
          filePath: "/foo/qux.ts",
          before: "before",
          after: "after",
          opType: "update",
        },
      ],
    }

    const state: State = {
      sessions: {
        session1: {
          ops: [writeOp, editOp, patchOp],
          updatedAt: Date.now(),
        },
      },
    }

    await store.save(state)
    const loaded = await store.load()
    expect(loaded).toEqual(state)
  })

  // -------------------------------------------------------------------------
  // load() — corrupted JSON recovery
  // -------------------------------------------------------------------------
  it("load() recovers from corrupted JSON by renaming and returning fresh State", async () => {
    const store = new StateStore({ stateFilePath })
    await fs.writeFile(stateFilePath, "not json at all", "utf-8")

    const state = await store.load()
    expect(state).toEqual({ sessions: {} })

    // Original file should be renamed to .corrupted-*
    const dir = path.dirname(stateFilePath)
    const files = await fs.readdir(dir)
    const corruptedFiles = files.filter((f) => f.startsWith(".corrupted-"))
    expect(corruptedFiles.length).toBe(1)
  })

  // -------------------------------------------------------------------------
  // load() — invalid shape recovery
  // -------------------------------------------------------------------------
  it("load() recovers from invalid object shape", async () => {
    const store = new StateStore({ stateFilePath })
    await fs.writeFile(stateFilePath, JSON.stringify({ notSessions: {} }), "utf-8")

    const state = await store.load()
    expect(state).toEqual({ sessions: {} })

    const dir = path.dirname(stateFilePath)
    const files = await fs.readdir(dir)
    const corruptedFiles = files.filter((f) => f.startsWith(".corrupted-"))
    expect(corruptedFiles.length).toBe(1)
  })

  // -------------------------------------------------------------------------
  // load() — TTL cleanup
  // -------------------------------------------------------------------------
  it("load() removes sessions older than retentionDays", async () => {
    const store = new StateStore({ stateFilePath, retentionDays: 7 })
    const now = Date.now()
    const eightDaysAgo = now - 8 * 86_400_000
    const sixDaysAgo = now - 6 * 86_400_000

    const state: State = {
      sessions: {
        oldSession: {
          ops: [{ type: "write", filePath: "/a.txt", before: null, after: "x" }],
          updatedAt: eightDaysAgo,
        },
        freshSession: {
          ops: [{ type: "write", filePath: "/b.txt", before: null, after: "y" }],
          updatedAt: sixDaysAgo,
        },
      },
    }

    await store.save(state)
    const loaded = await store.load()
    expect(loaded.sessions.oldSession).toBeUndefined()
    expect(loaded.sessions.freshSession).toBeDefined()
  })

  // -------------------------------------------------------------------------
  // recordOp() — creates session and appends op
  // -------------------------------------------------------------------------
  it("recordOp() creates session and appends op", async () => {
    const store = new StateStore({ stateFilePath })
    const op: WriteOp = {
      type: "write",
      filePath: "/test.txt",
      before: "before",
      after: "after",
    }

    await store.recordOp("sess1", op)
    const state = await store.load()
    const session = state.sessions.sess1

    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)
    expect(session.ops[0]).toEqual(op)
    expect(session.updatedAt).toBeGreaterThan(0)
  })

  // -------------------------------------------------------------------------
  // recordOp() — updates existing session
  // -------------------------------------------------------------------------
  it("recordOp() appends to existing session and updates updatedAt", async () => {
    const store = new StateStore({ stateFilePath })
    const op1: WriteOp = {
      type: "write",
      filePath: "/a.txt",
      before: null,
      after: "first",
    }
    const op2: EditOp = {
      type: "edit",
      filePath: "/a.txt",
      old: "first",
      new: "second",
      replaceAll: false,
    }

    await store.recordOp("sess1", op1)
    const before = Date.now()
    await new Promise((r) => setTimeout(r, 10))
    await store.recordOp("sess1", op2)
    const after = Date.now()

    const state = await store.load()
    const session = state.sessions.sess1

    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(2)
    expect(session.ops[0]).toEqual(op1)
    expect(session.ops[1]).toEqual(op2)
    expect(session.updatedAt).toBeGreaterThanOrEqual(before)
    expect(session.updatedAt).toBeLessThanOrEqual(after)
  })

  // -------------------------------------------------------------------------
  // recordOp() — size limit skips large WriteOp
  // -------------------------------------------------------------------------
  it("recordOp() skips WriteOp when after exceeds maxFileSize", async () => {
    const store = new StateStore({ stateFilePath, maxFileSize: 10 })
    const op: WriteOp = {
      type: "write",
      filePath: "/big.txt",
      before: null,
      after: "x".repeat(20),
    }

    await store.recordOp("sess1", op)
    const state = await store.load()
    expect(state.sessions.sess1).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // recordOp() — size limit skips large ApplyPatchOp
  // -------------------------------------------------------------------------
  it("recordOp() skips ApplyPatchOp when total after exceeds maxFileSize", async () => {
    const store = new StateStore({ stateFilePath, maxFileSize: 10 })
    const op: ApplyPatchOp = {
      type: "apply_patch",
      changes: [
        {
          filePath: "/big.txt",
          before: null,
          after: "x".repeat(20),
          opType: "add",
        },
      ],
    }

    await store.recordOp("sess1", op)
    const state = await store.load()
    expect(state.sessions.sess1).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // recordOp() — EditOp is NOT subject to size limit
  // -------------------------------------------------------------------------
  it("recordOp() records EditOp regardless of size", async () => {
    const store = new StateStore({ stateFilePath, maxFileSize: 10 })
    const op: EditOp = {
      type: "edit",
      filePath: "/big.txt",
      old: "x".repeat(100),
      new: "y".repeat(100),
      replaceAll: true,
    }

    await store.recordOp("sess1", op)
    const state = await store.load()
    expect(state.sessions.sess1).toBeDefined()
    if (!state.sessions.sess1) throw new Error("session should be defined")
    expect(state.sessions.sess1.ops).toHaveLength(1)
  })

  // -------------------------------------------------------------------------
  // clearSession()
  // -------------------------------------------------------------------------
  it("clearSession() removes session from state", async () => {
    const store = new StateStore({ stateFilePath })
    await store.recordOp("sess1", {
      type: "write",
      filePath: "/a.txt",
      before: null,
      after: "x",
    })
    await store.recordOp("sess2", {
      type: "write",
      filePath: "/b.txt",
      before: null,
      after: "y",
    })

    await store.clearSession("sess1")
    const state = await store.load()
    expect(state.sessions.sess1).toBeUndefined()
    expect(state.sessions.sess2).toBeDefined()
  })

  // -------------------------------------------------------------------------
  // getSession()
  // -------------------------------------------------------------------------
  it("getSession() returns session from loaded state", async () => {
    const store = new StateStore({ stateFilePath })
    await store.recordOp("sess1", {
      type: "write",
      filePath: "/a.txt",
      before: null,
      after: "x",
    })

    const session = await store.getSession("sess1")
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const missing = await store.getSession("no-such")
    expect(missing).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // Atomic save — concurrent saves don't corrupt
  // -------------------------------------------------------------------------
  it("concurrent save() calls do not corrupt state file", async () => {
    const store = new StateStore({ stateFilePath })

    const promises: Promise<void>[] = []
    for (let i = 0; i < 10; i++) {
      const state: State = {
        sessions: {
          [`sess${i}`]: {
            ops: [
              {
                type: "write",
                filePath: `/${i}.txt`,
                before: null,
                after: String(i),
              },
            ],
            updatedAt: Date.now(),
          },
        },
      }
      promises.push(store.save(state))
    }

    await Promise.all(promises)

    // Should be parseable
    const loaded = await store.load()
    expect(Object.keys(loaded.sessions).length).toBeGreaterThanOrEqual(1)
  })

  // -------------------------------------------------------------------------
  // createStateStore() factory
  // -------------------------------------------------------------------------
  it("createStateStore() returns a StateStore instance", () => {
    const store = createStateStore({ stateFilePath })
    expect(store).toBeInstanceOf(StateStore)
    expect(store.getStateFilePath()).toBe(stateFilePath)
  })

  // -------------------------------------------------------------------------
  // Default state file path follows xdg convention
  // -------------------------------------------------------------------------
  it("default state file path uses xdgData or falls back to homedir", () => {
    const store = new StateStore()
    const p = store.getStateFilePath()
    expect(p.endsWith("smart-undo-state.json")).toBe(true)
    expect(p.includes("opencode")).toBe(true)
  })
})
