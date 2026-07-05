import fs from "fs/promises"
import type { Hooks } from "@opencode-ai/plugin"
import type { StateStore, WriteOp, EditOp, ApplyPatchOp, ApplyPatchChange } from "./state"

export interface PluginOptions {
  maxFileSize?: number
  [key: string]: unknown
}

export interface TrackingHooks {
  "tool.execute.before": NonNullable<Hooks["tool.execute.before"]>
  "tool.execute.after": NonNullable<Hooks["tool.execute.after"]>
}

interface PendingBeforeEntry {
  filePath: string
  before: string | null
  oldString?: string
  newString?: string
  replaceAll?: boolean
  _skipped?: true
}

export function createTrackingHooks(
  state: StateStore,
  options: PluginOptions = {},
): TrackingHooks {
  const maxFileSize = options.maxFileSize ?? 1_048_576
  const pendingBefore = new Map<string, PendingBeforeEntry>()
  const pendingPatchBefore = new Map<string, Map<string, string | null>>()

  return {
    "tool.execute.before": async (input, output) => {
      if (input.tool === "apply_patch") {
        const patchText = output.args?.patchText
        if (!patchText || typeof patchText !== "string") {
          return
        }

        const filePaths = extractFilePathsFromPatch(patchText)
        if (filePaths.length === 0) return

        const beforeMap = new Map<string, string | null>()
        for (const filePath of filePaths) {
          if (filePath === "/dev/null") continue
          const content = await safeReadFile(filePath)
          if (content !== null && content.length > maxFileSize) {
            continue
          }
          beforeMap.set(filePath, content)
        }

        pendingPatchBefore.set(input.callID, beforeMap)
        return
      }

      if (input.tool !== "write" && input.tool !== "edit") {
        return
      }

      const filePath: string = output.args.filePath
      if (typeof filePath !== "string") {
        return
      }

      const before = await safeReadFile(filePath)

      if (before !== null && before.length > maxFileSize) {
        pendingBefore.set(input.callID, {
          filePath,
          before: null,
          oldString: output.args.oldString,
          newString: output.args.newString,
          replaceAll: output.args.replaceAll,
          _skipped: true,
        })
        return
      }

      pendingBefore.set(input.callID, {
        filePath,
        before,
        oldString: output.args.oldString,
        newString: output.args.newString,
        replaceAll: output.args.replaceAll,
      })
    },

    "tool.execute.after": async (input, output) => {
      if (input.tool === "apply_patch") {
        const patchText = input.args?.patchText
        if (!patchText || typeof patchText !== "string") {
          pendingPatchBefore.delete(input.callID)
          return
        }

        const operations = parsePatchOperations(patchText)
        if (operations.length === 0) {
          pendingPatchBefore.delete(input.callID)
          return
        }

        const beforeMap = pendingPatchBefore.get(input.callID) ?? new Map()

        const changes: ApplyPatchChange[] = []
        for (const op of operations) {
          let after: string | null = null
          if (op.opType !== "delete") {
            const readPath = op.movePath ?? op.filePath
            const content = await safeReadFile(readPath)
            if (content !== null && content.length > maxFileSize) {
              continue
            }
            after = content
          }

          const change: ApplyPatchChange = {
            filePath: op.filePath,
            before: beforeMap.get(op.filePath) ?? null,
            after,
            opType: op.opType,
          }
          if (op.movePath !== undefined) {
            change.movePath = op.movePath
          }
          changes.push(change)
        }

        if (changes.length === 0) {
          pendingPatchBefore.delete(input.callID)
          return
        }

        const patchOp: ApplyPatchOp = {
          type: "apply_patch",
          changes,
        }

        await state.recordOp(input.sessionID, patchOp)
        pendingPatchBefore.delete(input.callID)
        return
      }

      if (input.tool !== "write" && input.tool !== "edit") {
        return
      }

      const filePath: string = input.args.filePath
      if (typeof filePath !== "string") {
        pendingBefore.delete(input.callID)
        return
      }

      const pending = pendingBefore.get(input.callID)
      if (pending?._skipped && input.tool === "write") {
        pendingBefore.delete(input.callID)
        return
      }

      if (input.tool === "write") {
        const op: WriteOp = {
          type: "write",
          filePath,
          before: pending?.before ?? null,
          after: input.args.content,
        }
        await state.recordOp(input.sessionID, op)
      } else if (input.tool === "edit") {
        const op: EditOp = {
          type: "edit",
          filePath,
          old: input.args.oldString,
          new: input.args.newString,
          replaceAll: input.args.replaceAll ?? false,
        }
        await state.recordOp(input.sessionID, op)
      }

      pendingBefore.delete(input.callID)
    },
  }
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

function extractFilePathsFromPatch(patchText: string): string[] {
  const paths = new Set<string>()
  let match: RegExpExecArray | null

  const pppRegex = /^\+\+\+ (?:b\/)?(.+)$/gm
  while ((match = pppRegex.exec(patchText)) !== null) {
    const p = match[1]
    if (p && p !== "/dev/null") {
      paths.add(p)
    }
  }

  const dashesRegex = /^--- (?:a\/)?(.+)$/gm
  while ((match = dashesRegex.exec(patchText)) !== null) {
    const p = match[1]
    if (p && p !== "/dev/null") {
      paths.add(p)
    }
  }

  return Array.from(paths)
}

interface PatchOperation {
  filePath: string
  opType: "add" | "update" | "delete" | "move"
  movePath?: string
}

function parsePatchOperations(patchText: string): PatchOperation[] {
  const lines = patchText.split("\n")
  const operations: PatchOperation[] = []

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line === undefined || !line.startsWith("--- ")) {
      i++
      continue
    }

    const oldLine = line
    const oldPath = oldLine === "--- /dev/null"
      ? "/dev/null"
      : oldLine.replace(/^--- (?:a\/)?(.+)$/, "$1")

    i++
    const nextLine = lines[i]
    if (nextLine === undefined || !nextLine.startsWith("+++ ")) {
      continue
    }

    const newLine = nextLine
    const newPath = newLine === "+++ /dev/null"
      ? "/dev/null"
      : newLine.replace(/^\+\+\+ (?:b\/)?(.+)$/, "$1")

    let opType: "add" | "update" | "delete" | "move"
    let movePath: string | undefined

    if (oldPath === "/dev/null") {
      opType = "add"
    } else if (newPath === "/dev/null") {
      opType = "delete"
    } else if (oldPath === newPath) {
      opType = "update"
    } else {
      opType = "move"
      movePath = newPath
    }

    const filePath = oldPath === "/dev/null" ? newPath : oldPath
    const op: PatchOperation = { filePath, opType }
    if (movePath !== undefined) {
      op.movePath = movePath
    }
    operations.push(op)

    i++
  }

  return operations
}
