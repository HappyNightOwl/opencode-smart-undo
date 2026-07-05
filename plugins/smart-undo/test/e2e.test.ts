import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { StateStore } from "../src/state"
import { createTrackingHooks } from "../src/tracking"
import { reverseOps } from "../src/undo"

describe("smart-undo e2e", () => {
  let tmpDir: string
  let stateFilePath: string
  let state: StateStore

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "smart-undo-e2e-"))
    stateFilePath = path.join(tmpDir, "state.json")
    state = new StateStore({ stateFilePath })
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  // ---------------------------------------------------------------------------
  // Scenario A: write + edit + user-modify different region → /smart-undo
  // ---------------------------------------------------------------------------
  it("Scenario A: reverses write+edit and preserves user change in different region", async () => {
    const filePath = path.join(tmpDir, "test-fixture.txt")
    const hooks = createTrackingHooks(state)
    const sessionID = "sess-a"

    const initialContent = "line1\nline2\nline3\n"
    const editedContent = "line1\nmodified-line2\nline3\n"
    const userContent = "line1\nmodified-line2\nuser-line3\n"
    const expectedAfterUndo = "line1\nline2\nuser-line3\n"

    // Step 1: Write file via tracking hooks
    await hooks["tool.execute.before"](
      { tool: "write", sessionID, callID: "w1" },
      { args: { filePath, content: initialContent } },
    )
    await fs.writeFile(filePath, initialContent, "utf-8")
    await hooks["tool.execute.after"](
      { tool: "write", sessionID, callID: "w1", args: { filePath, content: initialContent } },
      { title: "Write", output: "done", metadata: {} },
    )

    // Step 2: Edit file via tracking hooks (replace "line2" with "modified-line2")
    await hooks["tool.execute.before"](
      { tool: "edit", sessionID, callID: "e1" },
      { args: { filePath, oldString: "line2", newString: "modified-line2" } },
    )
    await fs.writeFile(filePath, editedContent, "utf-8")
    await hooks["tool.execute.after"](
      { tool: "edit", sessionID, callID: "e1", args: { filePath, oldString: "line2", newString: "modified-line2" } },
      { title: "Edit", output: "done", metadata: {} },
    )

    // Step 3: User modifies a different region (line3 → user-line3)
    await fs.writeFile(filePath, userContent, "utf-8")

    // Step 4: Run /smart-undo
    const result = await reverseOps(state, sessionID)

    // Step 5: Assert only edit was reversed (write skipped because content changed)
    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(1)

    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe(expectedAfterUndo)

    // Step 6: Assert session is cleared
    const session = await state.getSession(sessionID)
    expect(session).toBeUndefined()
  })

  // ---------------------------------------------------------------------------
  // Scenario B: apply_patch without user mod → restored
  // ---------------------------------------------------------------------------
  it("Scenario B: reverses apply_patch update when file is unmodified", async () => {
    const filePath = path.join(tmpDir, "test-patch.txt")
    const hooks = createTrackingHooks(state)
    const sessionID = "sess-b"

    // Step 1: Create initial file
    await fs.writeFile(filePath, "original\n", "utf-8")

    // Step 2: Simulate apply_patch tool call using tracking hooks
    // Use absolute paths in the patch so hook file reads resolve correctly
    const patchText = [
      `--- ${filePath}`,
      `+++ ${filePath}`,
      "@@ -1 +1 @@",
      "-original",
      "+patched",
    ].join("\n") + "\n"

    await hooks["tool.execute.before"](
      { tool: "apply_patch", sessionID, callID: "p1" },
      { args: { patchText } },
    )

    // Mutate file to match patch output
    await fs.writeFile(filePath, "patched\n", "utf-8")

    await hooks["tool.execute.after"](
      { tool: "apply_patch", sessionID, callID: "p1", args: { patchText } },
      { title: "Apply Patch", output: "done", metadata: {} },
    )

    // Step 3: Run /smart-undo
    const result = await reverseOps(state, sessionID)

    expect(result.reversed).toBe(1)
    expect(result.skipped).toBe(0)

    // Step 4: Assert file restored to original
    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("original\n")
  })

  // ---------------------------------------------------------------------------
  // Scenario C: apply_patch with user mod → skipped
  // ---------------------------------------------------------------------------
  it("Scenario C: skips apply_patch update when user has modified the file", async () => {
    const filePath = path.join(tmpDir, "test-patch.txt")
    const hooks = createTrackingHooks(state)
    const sessionID = "sess-c"

    // Step 1: Create initial file
    await fs.writeFile(filePath, "original\n", "utf-8")

    // Step 2: Simulate apply_patch
    const patchText = [
      `--- ${filePath}`,
      `+++ ${filePath}`,
      "@@ -1 +1 @@",
      "-original",
      "+patched",
    ].join("\n") + "\n"

    await hooks["tool.execute.before"](
      { tool: "apply_patch", sessionID, callID: "p1" },
      { args: { patchText } },
    )

    await fs.writeFile(filePath, "patched\n", "utf-8")

    await hooks["tool.execute.after"](
      { tool: "apply_patch", sessionID, callID: "p1", args: { patchText } },
      { title: "Apply Patch", output: "done", metadata: {} },
    )

    // Step 3: User modifies the file (adds extra line)
    await fs.writeFile(filePath, "patched\nuser-extra\n", "utf-8")

    // Step 4: Run /smart-undo
    const result = await reverseOps(state, sessionID)

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)

    // Step 5: Assert file unchanged
    const content = await fs.readFile(filePath, "utf-8")
    expect(content).toBe("patched\nuser-extra\n")
  })

  // ---------------------------------------------------------------------------
  // Scenario D: missing file → skipped
  // ---------------------------------------------------------------------------
  it("Scenario D: skips write op gracefully when file has been deleted", async () => {
    const filePath = path.join(tmpDir, "test-delete.txt")
    const hooks = createTrackingHooks(state)
    const sessionID = "sess-d"

    // Step 1: Write file via tracking hooks
    await hooks["tool.execute.before"](
      { tool: "write", sessionID, callID: "w1" },
      { args: { filePath, content: "content\n" } },
    )
    await fs.writeFile(filePath, "content\n", "utf-8")
    await hooks["tool.execute.after"](
      { tool: "write", sessionID, callID: "w1", args: { filePath, content: "content\n" } },
      { title: "Write", output: "done", metadata: {} },
    )

    // Step 2: User deletes the file manually
    await fs.unlink(filePath)

    // Step 3: Run /smart-undo
    const result = await reverseOps(state, sessionID)

    expect(result.reversed).toBe(0)
    expect(result.skipped).toBe(1)
    expect(result.errors).toEqual([])

    // Step 4: File should remain deleted
    await expect(fs.access(filePath)).rejects.toBeDefined()
  })
})
