import fs from "fs/promises"
import type { StateStore, WriteOp, EditOp, ApplyPatchOp, ApplyPatchChange } from "./state"

export interface UndoResult {
  reversed: number
  skipped: number
  errors: string[]
  summary: string
}

export async function reverseOps(
  state: StateStore,
  sessionID: string,
  maxFileSize: number = 1_048_576,
): Promise<UndoResult> {
  const session = await state.getSession(sessionID)
  if (!session || session.ops.length === 0) {
    return {
      reversed: 0,
      skipped: 0,
      errors: [],
      summary: "No operations to undo.",
    }
  }

  let reversed = 0
  let skipped = 0
  const errors: string[] = []

  // Iterate ops in REVERSE order using index-based loop
  for (let i = session.ops.length - 1; i >= 0; i--) {
    const op = session.ops[i]
    if (op === undefined) continue

    try {
      if (op.type === "edit") {
        const result = await reverseEditOp(op, maxFileSize)
        if (result === "reversed") reversed++
        else if (result === "skipped") skipped++
      } else if (op.type === "write") {
        const result = await reverseWriteOp(op, maxFileSize)
        if (result === "reversed") reversed++
        else if (result === "skipped") skipped++
      } else if (op.type === "apply_patch") {
        const result = await reverseApplyPatchOp(op, maxFileSize)
        reversed += result.reversed
        skipped += result.skipped
        errors.push(...result.errors)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      errors.push(`Error reversing op at index ${i}: ${message}`)
      skipped++
    }
  }

  await state.clearSession(sessionID)

  const summary = `Smart undo: reversed ${reversed} operations, skipped ${skipped} (user-modified or missing).`
  return { reversed, skipped, errors, summary }
}

// ---------------------------------------------------------------------------
// EditOp reversal
// ---------------------------------------------------------------------------

async function reverseEditOp(op: EditOp, maxFileSize: number): Promise<"reversed" | "skipped"> {
  if (op.new.length === 0) {
    return "skipped"
  }

  const current = await safeReadFile(op.filePath)
  if (current === null) {
    return "skipped"
  }

  if (!current.includes(op.new)) {
    return "skipped"
  }

  const restored = op.replaceAll
    ? current.split(op.new).join(op.old)
    : current.replace(op.new, op.old)

  if (restored.length > maxFileSize) {
    return "skipped"
  }

  await fs.writeFile(op.filePath, restored, "utf-8")
  return "reversed"
}

// ---------------------------------------------------------------------------
// WriteOp reversal
// ---------------------------------------------------------------------------

async function reverseWriteOp(op: WriteOp, maxFileSize: number): Promise<"reversed" | "skipped"> {
  const current = await safeReadFile(op.filePath)
  if (current === null) {
    return "skipped"
  }

  if (current !== op.after) {
    return "skipped"
  }

  if (op.before !== null) {
    if (op.before.length > maxFileSize) {
      return "skipped"
    }
    await fs.writeFile(op.filePath, op.before, "utf-8")
  } else {
    await fs.unlink(op.filePath)
  }

  return "reversed"
}

// ---------------------------------------------------------------------------
// ApplyPatchOp reversal
// ---------------------------------------------------------------------------

async function reverseApplyPatchOp(
  op: ApplyPatchOp,
  maxFileSize: number,
): Promise<{ reversed: number; skipped: number; errors: string[] }> {
  let reversed = 0
  let skipped = 0
  const errors: string[] = []

  // Iterate changes in REVERSE order
  for (let j = op.changes.length - 1; j >= 0; j--) {
    const change = op.changes[j]
    if (change === undefined) continue

    try {
      const result = await reverseApplyPatchChange(change, maxFileSize)
      if (result === "reversed") reversed++
      else if (result === "skipped") skipped++
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      errors.push(`Error reversing change for ${change.filePath}: ${message}`)
      skipped++
    }
  }

  return { reversed, skipped, errors }
}

async function safeReadFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8")
  } catch (err) {
    if (err instanceof Error) {
      // Expected when file does not exist or is unreadable
      return null
    }
    throw err
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch (err) {
    if (err instanceof Error) {
      return false
    }
    throw err
  }
}

async function reverseApplyPatchChange(
  change: ApplyPatchChange,
  maxFileSize: number,
): Promise<"reversed" | "skipped"> {
  switch (change.opType) {
    case "update": {
      const current = await safeReadFile(change.filePath)
      if (current === null) {
        return "skipped"
      }

      if (current !== change.after) {
        return "skipped"
      }

      if (change.before !== null) {
        if (change.before.length > maxFileSize) {
          return "skipped"
        }
        await fs.writeFile(change.filePath, change.before, "utf-8")
        return "reversed"
      }

      return "skipped"
    }

    case "add": {
      const current = await safeReadFile(change.filePath)
      if (current === null) {
        return "skipped"
      }

      if (current !== change.after) {
        return "skipped"
      }

      await fs.unlink(change.filePath)
      return "reversed"
    }

    case "delete": {
      if (await fileExists(change.filePath)) {
        // File exists — skip because it should not exist after a delete
        return "skipped"
      }

      if (change.before !== null) {
        if (change.before.length > maxFileSize) {
          return "skipped"
        }
        await fs.writeFile(change.filePath, change.before, "utf-8")
        return "reversed"
      }

      return "skipped"
    }

    case "move": {
      if (change.movePath === undefined) {
        return "skipped"
      }

      const currentAtMovePath = await safeReadFile(change.movePath)
      if (currentAtMovePath === null) {
        return "skipped"
      }

      if (currentAtMovePath !== change.after) {
        return "skipped"
      }

      if (change.before !== null) {
        if (change.before.length > maxFileSize) {
          return "skipped"
        }
        await fs.writeFile(change.filePath, change.before, "utf-8")
      }

      await fs.unlink(change.movePath)
      return "reversed"
    }
  }
}
