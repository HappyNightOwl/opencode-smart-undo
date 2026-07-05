import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { StateStore } from "./state"
import { reverseOps, type UndoResult } from "./undo"

describe("reverseOps", () => {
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
  // write→edit→/smart-undo: both reversed
  // -------------------------------------------------------------------------
  it("reverses write and edit in reverse order", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "original", "utf-8")

    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: "original",
      after: "written",
    })

    await fs.writeFile(filePath, "written", "utf-8")

    await state.recordOp("sess1", {
      type: "edit",
      filePath,
      old: "written",
      new: "edited",
      replaceAll: false,
    })

    await fs.writeFile(filePath, "edited", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(2)
    expect(result.skipped).toBe(0)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("original")

    const session = await state.getSession("sess1")
    expect(session).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // write→user modifies file→/smart-undo: write skipped, user content preserved
  // -------------------------------------------------------------------------
  it("skips write op when user has modified the file", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "written", "utf-8")

    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: null,
      after: "written",
    })

    // User modifies the file
    await fs.writeFile(filePath, "user content", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("user content")
  })

  // -------------------------------------------------------------------------
  // edit→user modifies edited region→/smart-undo: edit skipped
  // -------------------------------------------------------------------------
  it("skips edit op when user has modified the edited region", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "hello world", "utf-8")

    await state.recordOp("sess1", {
      type: "edit",
      filePath,
      old: "world",
      new: "universe",
      replaceAll: false,
    })

    await fs.writeFile(filePath, "hello universe", "utf-8")

    // User modifies the edited region
    await fs.writeFile(filePath, "hello modified", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("hello modified")
  })

  // -------------------------------------------------------------------------
  // edit→user modifies different region→/smart-undo: edit reversed, user change preserved
  // -------------------------------------------------------------------------
  it("reverses edit while preserving user changes in other regions", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "hello world foo", "utf-8")

    await state.recordOp("sess1", {
      type: "edit",
      filePath,
      old: "world",
      new: "universe",
      replaceAll: false,
    })

    await fs.writeFile(filePath, "hello universe foo", "utf-8")

    // User modifies a different region
    await fs.writeFile(filePath, "hello universe bar", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("hello world bar")
  })

  // -------------------------------------------------------------------------
  // /smart-undo with no ops → "No operations to undo."
  // -------------------------------------------------------------------------
  it("returns no-ops message when session has no operations", async () => {
    const result = await reverseOps(state, "nonexistent-session")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(0)
    expect(result.errors).toEqual([])
    expect(result.summary).toBe("No operations to undo.")
  })

  it("returns no-ops message when session exists but ops array is empty", async () => {
    await state.recordOp("sess1", {
      type: "write",
      filePath: path.join(tmpDir, "dummy.txt"),
      before: null,
      after: "x",
    })

    // Clear the session manually to create empty session? No, recordOp adds an op.
    // Let's create a state file with empty ops directly
    await state.save({ sessions: { sess1: { ops: [], updatedAt: Date.now() } } })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(0)
    expect(result.summary).toBe("No operations to undo.")
  })

  // -------------------------------------------------------------------------
  // /smart-undo when file deleted → op skipped, no crash
  // -------------------------------------------------------------------------
  it("skips write op gracefully when file has been deleted", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "content", "utf-8")

    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: null,
      after: "content",
    })

    // User deletes the file
    await fs.unlink(filePath)

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.errors).toEqual([])

    // File should remain deleted
    await expect(fs.access(filePath)).rejects.toBeDefined()
  })

  // -------------------------------------------------------------------------
  // edit with empty newString → skipped, no corruption
  // -------------------------------------------------------------------------
  it("skips edit op with empty newString without corrupting file", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "hello", "utf-8")

    await state.recordOp("sess1", {
      type: "edit",
      filePath,
      old: "foo",
      new: "",
      replaceAll: false,
    })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("hello")
  })

  // -------------------------------------------------------------------------
  // apply_patch without user mod → restored
  // -------------------------------------------------------------------------
  it("reverses apply_patch update when file is unmodified", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "modified", "utf-8")

    await state.recordOp("sess1", {
      type: "apply_patch",
      changes: [
        {
          filePath,
          before: "original",
          after: "modified",
          opType: "update",
        },
      ],
    })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("original")
  })

  // -------------------------------------------------------------------------
  // apply_patch with user mod → skipped
  // -------------------------------------------------------------------------
  it("skips apply_patch update when user has modified the file", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "original", "utf-8")

    await state.recordOp("sess1", {
      type: "apply_patch",
      changes: [
        {
          filePath,
          before: "original",
          after: "modified",
          opType: "update",
        },
      ],
    })

    // User modifies the file to something else
    await fs.writeFile(filePath, "user content", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("user content")
  })

  // -------------------------------------------------------------------------
  // apply_patch add → delete file on undo
  // -------------------------------------------------------------------------
  it("reverses apply_patch add by deleting the file", async () => {
    const filePath = path.join(tmpDir, "newfile.txt")
    await fs.writeFile(filePath, "new content", "utf-8")

    await state.recordOp("sess1", {
      type: "apply_patch",
      changes: [
        {
          filePath,
          before: null,
          after: "new content",
          opType: "add",
        },
      ],
    })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    await expect(fs.access(filePath)).rejects.toBeDefined()
  })

  // -------------------------------------------------------------------------
  // apply_patch delete → recreate file on undo
  // -------------------------------------------------------------------------
  it("reverses apply_patch delete by recreating the file", async () => {
    const filePath = path.join(tmpDir, "oldfile.txt")
    // File does not exist (was deleted)

    await state.recordOp("sess1", {
      type: "apply_patch",
      changes: [
        {
          filePath,
          before: "old content",
          after: null,
          opType: "delete",
        },
      ],
    })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("old content")
  })

  // -------------------------------------------------------------------------
  // apply_patch move → move back on undo
  // -------------------------------------------------------------------------
  it("reverses apply_patch move by moving file back", async () => {
    const oldPath = path.join(tmpDir, "oldfile.txt")
    const newPath = path.join(tmpDir, "newfile.txt")
    await fs.writeFile(newPath, "moved content", "utf-8")

    await state.recordOp("sess1", {
      type: "apply_patch",
      changes: [
        {
          filePath: oldPath,
          before: "original content",
          after: "moved content",
          opType: "move",
          movePath: newPath,
        },
      ],
    })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    const content = await fs.readFile(oldPath, "utf-8")
    expect(content).toBe("original content")

    await expect(fs.access(newPath)).rejects.toBeDefined()
  })

  // -------------------------------------------------------------------------
  // edit replaceAll
  // -------------------------------------------------------------------------
  it("reverses edit with replaceAll replacing all occurrences", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "foo bar foo", "utf-8")

    await state.recordOp("sess1", {
      type: "edit",
      filePath,
      old: "foo",
      new: "baz",
      replaceAll: true,
    })

    await fs.writeFile(filePath, "baz bar baz", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("foo bar foo")
  })

  // -------------------------------------------------------------------------
  // summary format
  // -------------------------------------------------------------------------
  it("produces correct summary string", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "written", "utf-8")

    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: null,
      after: "written",
    })

    // User modifies so write is skipped
    await fs.writeFile(filePath, "user content", "utf-8")

    const result = await reverseOps(state, "sess1")

    expect(result.summary).toBe("Smart undo: reversed 0 operations, skipped 1 (user-modified or missing).")
  })

  // -------------------------------------------------------------------------
  // clearSession called after undo
  // -------------------------------------------------------------------------
  it("clears session after undo", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "content", "utf-8")

    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: null,
      after: "content",
    })

    await reverseOps(state, "sess1")

    const session = await state.getSession("sess1")
    expect(session).toBeUndefined()
  })

  // -------------------------------------------------------------------------
  // maxFileSize guard
  // -------------------------------------------------------------------------
  it("skips write reversal when before content exceeds maxFileSize", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "after", "utf-8")

    const beforeContent = "x".repeat(20)
    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: beforeContent,
      after: "after",
    })

    const result = await reverseOps(state, "sess1", 10)

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("after")
  })

  // -------------------------------------------------------------------------
  // write with before=null restores by deleting file
  // -------------------------------------------------------------------------
  it("reverses write with before=null by deleting the file", async () => {
    const filePath = path.join(tmpDir, "test.txt")
    await fs.writeFile(filePath, "new content", "utf-8")

    await state.recordOp("sess1", {
      type: "write",
      filePath,
      before: null,
      after: "new content",
    })

    const result = await reverseOps(state, "sess1")

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    await expect(fs.access(filePath)).rejects.toBeDefined()
  })
})
