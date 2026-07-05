import fs from "fs/promises"
import type { Hooks } from "@opencode-ai/plugin"
import type { StateStore, WriteOp, EditOp } from "./state"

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
  _skipped?: true
}

export function createTrackingHooks(
  state: StateStore,
  options: PluginOptions = {},
): TrackingHooks {
  const maxFileSize = options.maxFileSize ?? 1_048_576
  const pendingBefore = new Map<string, PendingBeforeEntry>()

  return {
    "tool.execute.before": async (input, output) => {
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
          _skipped: true,
        })
        return
      }

      pendingBefore.set(input.callID, {
        filePath,
        before,
      })
    },

    "tool.execute.after": async (input, output) => {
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
      return null
    }
    throw err
  }
}
