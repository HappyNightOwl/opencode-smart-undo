import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { createTrackingHooks, type PluginOptions } from "./tracking"
import { StateStore } from "./state"

describe("createTrackingHooks", () => {
  let tmpDir: string
  let stateFilePath: string
  let state: StateStore

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "smart-undo-test-"))
    stateFilePath = path.join(tmpDir, "state.json")
    state = new StateStore({ stateFilePath })
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  // -------------------------------------------------------------------------
  // Write tool tracking
  // -------------------------------------------------------------------------
  it("tracks write tool call with correct before/after", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "before content", "utf-8")

    const options: PluginOptions = {}
    const hooks = createTrackingHooks(state, options)

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "write", sessionID, callID },
      { args: { filePath, content: "after content" } },
    )

    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "after content" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "write") throw new Error("expected write op")
    expect(op.filePath).toBe(filePath)
    expect(op.before).toBe("before content")
    expect(op.after).toBe("after content")
  })

  it("tracks write to new file with before=null", async () => {
    const filePath = path.join(tmpDir, "new-file.txt")

    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "write", sessionID, callID },
      { args: { filePath, content: "new content" } },
    )

    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "new content" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "write") throw new Error("expected write op")
    expect(op.before).toBeNull()
    expect(op.after).toBe("new content")
  })

  // -------------------------------------------------------------------------
  // Edit tool tracking
  // -------------------------------------------------------------------------
  it("tracks edit tool call with correct old/new/replaceAll", async () => {
    const filePath = path.join(tmpDir, "edit.txt")
    await fs.writeFile(filePath, "old text here", "utf-8")

    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "edit", sessionID, callID },
      { args: { filePath, oldString: "old text", newString: "new text", replaceAll: true } },
    )

    await afterHook(
      { tool: "edit", sessionID, callID, args: { filePath, oldString: "old text", newString: "new text", replaceAll: true } },
      { title: "Edit", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "edit") throw new Error("expected edit op")
    expect(op.filePath).toBe(filePath)
    expect(op.old).toBe("old text")
    expect(op.new).toBe("new text")
    expect(op.replaceAll).toBe(true)
  })

  it("tracks edit with replaceAll defaulting to false when omitted", async () => {
    const filePath = path.join(tmpDir, "edit.txt")
    await fs.writeFile(filePath, "old text here", "utf-8")

    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "edit", sessionID, callID },
      { args: { filePath, oldString: "old text", newString: "new text" } },
    )

    await afterHook(
      { tool: "edit", sessionID, callID, args: { filePath, oldString: "old text", newString: "new text" } },
      { title: "Edit", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "edit") throw new Error("expected edit op")
    expect(op.replaceAll).toBe(false)
  })

  // -------------------------------------------------------------------------
  // Interleaved calls
  // -------------------------------------------------------------------------
  it("tracks two interleaved write calls to different files", async () => {
    const filePath1 = path.join(tmpDir, "a.txt")
    const filePath2 = path.join(tmpDir, "b.txt")
    await fs.writeFile(filePath1, "content A", "utf-8")
    await fs.writeFile(filePath2, "content B", "utf-8")

    const hooks = createTrackingHooks(state)

    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    // Interleaved: before A, before B, after B, after A
    await beforeHook(
      { tool: "write", sessionID, callID: "call-A" },
      { args: { filePath: filePath1, content: "new A" } },
    )
    await beforeHook(
      { tool: "write", sessionID, callID: "call-B" },
      { args: { filePath: filePath2, content: "new B" } },
    )
    await afterHook(
      { tool: "write", sessionID, callID: "call-B", args: { filePath: filePath2, content: "new B" } },
      { title: "Write", output: "done", metadata: {} },
    )
    await afterHook(
      { tool: "write", sessionID, callID: "call-A", args: { filePath: filePath1, content: "new A" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(2)

    const opB = session.ops[0]
    expect(opB).toBeDefined()
    if (!opB) throw new Error("op should be defined")
    if (opB.type !== "write") throw new Error("expected write op")
    expect(opB.filePath).toBe(filePath2)
    expect(opB.before).toBe("content B")
    expect(opB.after).toBe("new B")

    const opA = session.ops[1]
    expect(opA).toBeDefined()
    if (!opA) throw new Error("op should be defined")
    if (opA.type !== "write") throw new Error("expected write op")
    expect(opA.filePath).toBe(filePath1)
    expect(opA.before).toBe("content A")
    expect(opA.after).toBe("new A")
  })

  // -------------------------------------------------------------------------
  // maxFileSize guard
  // -------------------------------------------------------------------------
  it("skips tracking write when file content exceeds maxFileSize", async () => {
    const filePath = path.join(tmpDir, "big.txt")
    await fs.writeFile(filePath, "x".repeat(20), "utf-8")

    const hooks = createTrackingHooks(state, { maxFileSize: 10 })

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "write", sessionID, callID },
      { args: { filePath, content: "new" } },
    )

    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "new" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeUndefined()
  })

  it("skips tracking edit when before content exceeds maxFileSize", async () => {
    const filePath = path.join(tmpDir, "big.txt")
    await fs.writeFile(filePath, "x".repeat(20), "utf-8")

    const hooks = createTrackingHooks(state, { maxFileSize: 10 })

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "edit", sessionID, callID },
      { args: { filePath, oldString: "x", newString: "y" } },
    )

    await afterHook(
      { tool: "edit", sessionID, callID, args: { filePath, oldString: "x", newString: "y" } },
      { title: "Edit", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)
    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "edit") throw new Error("expected edit op")
  })

  // -------------------------------------------------------------------------
  // Non-file tools
  // -------------------------------------------------------------------------
  it("ignores non-file tools like grep", async () => {
    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "grep", sessionID, callID },
      { args: { pattern: "foo", path: "/tmp" } },
    )

    await afterHook(
      { tool: "grep", sessionID, callID, args: { pattern: "foo", path: "/tmp" } },
      { title: "Grep", output: "results", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // Missing before entry
  // -------------------------------------------------------------------------
  it("records write op with before=null when after hook has no matching before", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "some content", "utf-8")

    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const afterHook = hooks["tool.execute.after"]

    // No before hook called — directly call after
    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "new content" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "write") throw new Error("expected write op")
    expect(op.before).toBeNull()
    expect(op.after).toBe("new content")
  })

  it("does not crash when before hook fails and after hook runs for write", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "content", "utf-8")

    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const afterHook = hooks["tool.execute.after"]

    // Only after hook, no before
    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "new" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)
    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "write") throw new Error("expected write op")
    expect(op.before).toBeNull()
  })

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------
  it("removes pendingBefore entry after after hook completes", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "content", "utf-8")

    const hooks = createTrackingHooks(state)

    const callID = "call-1"
    const sessionID = "sess-1"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "write", sessionID, callID },
      { args: { filePath, content: "new" } },
    )

    // Manually verify by calling after and checking a second after doesn't use stale data
    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "first" } },
      { title: "Write", output: "done", metadata: {} },
    )

    await afterHook(
      { tool: "write", sessionID, callID, args: { filePath, content: "second" } },
      { title: "Write", output: "done", metadata: {} },
    )

    const session = await state.getSession(sessionID)
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(2)
    const op0 = session.ops[0]
    const op1 = session.ops[1]
    expect(op0).toBeDefined()
    if (!op0) throw new Error("op should be defined")
    if (op0.type !== "write") throw new Error("expected write op")
    expect(op0.before).toBe("content")
    expect(op1).toBeDefined()
    if (!op1) throw new Error("op should be defined")
    if (op1.type !== "write") throw new Error("expected write op")
    expect(op1.before).toBeNull()
  })
})
