import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { createTrackingHooks, type PluginOptions } from "./tracking"
import { StateStore } from "./state"

describe("apply_patch tracking", () => {
  let tmpDir: string
  let stateFilePath: string
  let state: StateStore
  let hooks: ReturnType<typeof createTrackingHooks>
  let options: PluginOptions

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "smart-undo-test-"))
    stateFilePath = path.join(tmpDir, "state.json")
    state = new StateStore({ stateFilePath })
    options = { maxFileSize: 1_048_576 }
    hooks = createTrackingHooks(state, options)
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  // -------------------------------------------------------------------------
  // Single apply_patch updating 2 files
  // -------------------------------------------------------------------------
  it("tracks single apply_patch updating 2 files", async () => {
    const file1 = path.join(tmpDir, "file1.txt")
    const file2 = path.join(tmpDir, "file2.txt")

    await fs.writeFile(file1, "content1\n", "utf-8")
    await fs.writeFile(file2, "content2\n", "utf-8")

    // Use absolute paths directly (no a/ or b/ prefix) so regex captures full path
    const patchText = `--- ${file1}
+++ ${file1}
@@ -1 +1 @@
-content1
+updated1
--- ${file2}
+++ ${file2}
@@ -1 +1 @@
-content2
+updated2
`

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    // Simulate patch application
    await fs.writeFile(file1, "updated1\n", "utf-8")
    await fs.writeFile(file2, "updated2\n", "utf-8")

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "apply_patch") throw new Error("expected apply_patch op")
    expect(op.changes).toHaveLength(2)

    const change1 = op.changes[0]
    expect(change1).toBeDefined()
    if (!change1) throw new Error("change should be defined")
    expect(change1.filePath).toBe(file1)
    expect(change1.before).toBe("content1\n")
    expect(change1.after).toBe("updated1\n")
    expect(change1.opType).toBe("update")

    const change2 = op.changes[1]
    expect(change2).toBeDefined()
    if (!change2) throw new Error("change should be defined")
    expect(change2.filePath).toBe(file2)
    expect(change2.before).toBe("content2\n")
    expect(change2.after).toBe("updated2\n")
    expect(change2.opType).toBe("update")
  })

  // -------------------------------------------------------------------------
  // apply_patch creates file
  // -------------------------------------------------------------------------
  it("tracks apply_patch creating a file", async () => {
    const newFile = path.join(tmpDir, "newfile.txt")

    const patchText = `--- /dev/null
+++ ${newFile}
@@ -0,0 +1 @@
+new content
`

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    // Simulate patch application
    await fs.writeFile(newFile, "new content\n", "utf-8")

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "apply_patch") throw new Error("expected apply_patch op")
    expect(op.changes).toHaveLength(1)

    const change = op.changes[0]
    expect(change).toBeDefined()
    if (!change) throw new Error("change should be defined")
    expect(change.filePath).toBe(newFile)
    expect(change.before).toBeNull()
    expect(change.after).toBe("new content\n")
    expect(change.opType).toBe("add")
  })

  // -------------------------------------------------------------------------
  // apply_patch deletes file
  // -------------------------------------------------------------------------
  it("tracks apply_patch deleting a file", async () => {
    const oldFile = path.join(tmpDir, "oldfile.txt")
    await fs.writeFile(oldFile, "old content\n", "utf-8")

    const patchText = `--- ${oldFile}
+++ /dev/null
@@ -1 +0,0 @@
-old content
`

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    // Simulate patch application
    await fs.rm(oldFile)

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "apply_patch") throw new Error("expected apply_patch op")
    expect(op.changes).toHaveLength(1)

    const change = op.changes[0]
    expect(change).toBeDefined()
    if (!change) throw new Error("change should be defined")
    expect(change.filePath).toBe(oldFile)
    expect(change.before).toBe("old content\n")
    expect(change.after).toBeNull()
    expect(change.opType).toBe("delete")
  })

  // -------------------------------------------------------------------------
  // apply_patch moves file
  // -------------------------------------------------------------------------
  it("tracks apply_patch moving a file", async () => {
    const oldFile = path.join(tmpDir, "oldfile.txt")
    const newFile = path.join(tmpDir, "newfile.txt")
    await fs.writeFile(oldFile, "move me\n", "utf-8")

    const patchText = `--- ${oldFile}
+++ ${newFile}
@@ -1 +1 @@
-move me
+moved
`

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    // Simulate patch application
    await fs.writeFile(newFile, "moved\n", "utf-8")
    await fs.rm(oldFile)

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "apply_patch") throw new Error("expected apply_patch op")
    expect(op.changes).toHaveLength(1)

    const change = op.changes[0]
    expect(change).toBeDefined()
    if (!change) throw new Error("change should be defined")
    expect(change.filePath).toBe(oldFile)
    expect(change.opType).toBe("move")
    expect(change.movePath).toBe(newFile)
    expect(change.after).toBe("moved\n")
  })

  // -------------------------------------------------------------------------
  // Empty patch
  // -------------------------------------------------------------------------
  it("does not record op for empty patch", async () => {
    const patchText = "*** Begin Patch\n*** End Patch"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // Files > maxFileSize skipped
  // -------------------------------------------------------------------------
  it("skips files larger than maxFileSize", async () => {
    const smallFile = path.join(tmpDir, "small.txt")
    const bigFile = path.join(tmpDir, "big.txt")

    await fs.writeFile(smallFile, "ok\n", "utf-8")
    await fs.writeFile(bigFile, "x".repeat(20), "utf-8")

    const patchText = `--- ${smallFile}
+++ ${smallFile}
@@ -1 +1 @@
-ok
+ok2
--- ${bigFile}
+++ ${bigFile}
@@ -1 +1 @@
-x
+y
`

    hooks = createTrackingHooks(state, { maxFileSize: 10 })

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    // Simulate patch application
    await fs.writeFile(smallFile, "ok2\n", "utf-8")
    await fs.writeFile(bigFile, "y".repeat(20), "utf-8")

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeDefined()
    if (!session) throw new Error("session should be defined")
    expect(session.ops).toHaveLength(1)

    const op = session.ops[0]
    expect(op).toBeDefined()
    if (!op) throw new Error("op should be defined")
    if (op.type !== "apply_patch") throw new Error("expected apply_patch op")
    expect(op.changes).toHaveLength(1)

    const change = op.changes[0]
    expect(change).toBeDefined()
    if (!change) throw new Error("change should be defined")
    expect(change.filePath).toBe(smallFile)
    expect(change.opType).toBe("update")
  })

  // -------------------------------------------------------------------------
  // Malformed patchText
  // -------------------------------------------------------------------------
  it("does not crash or record op for malformed patch", async () => {
    const patchText = "this is not a valid patch at all"

    const beforeHook = hooks["tool.execute.before"]
    const afterHook = hooks["tool.execute.after"]

    await beforeHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1" },
      { args: { patchText } }
    )

    await afterHook(
      { tool: "apply_patch", sessionID: "sess1", callID: "call1", args: { patchText } },
      { title: "Success", output: "done", metadata: {} }
    )

    const session = await state.getSession("sess1")
    expect(session).toBeUndefined()
  })
})
