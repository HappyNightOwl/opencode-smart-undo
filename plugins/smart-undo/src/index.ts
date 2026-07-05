import type { PluginModule, Hooks, PluginOptions } from "@opencode-ai/plugin"
import { createStateStore, type StateStoreOptions } from "./state"
import { createTrackingHooks } from "./tracking"
import { reverseOps } from "./undo"

function parseStateStoreOptions(options: PluginOptions | undefined): StateStoreOptions {
  if (!options) {
    return {}
  }
  const result: StateStoreOptions = {}
  if (typeof options.retentionDays === "number") {
    result.retentionDays = options.retentionDays
  }
  if (typeof options.maxFileSize === "number") {
    result.maxFileSize = options.maxFileSize
  }
  if (typeof options.stateFilePath === "string") {
    result.stateFilePath = options.stateFilePath
  }
  return result
}

const plugin: PluginModule = {
  id: "smart-undo",
  async server(input, options): Promise<Hooks> {
    const state = createStateStore(parseStateStoreOptions(options))
    const trackingHooks = createTrackingHooks(state, options)

    return {
      ...trackingHooks,
      "command.execute.before": async (input, output) => {
        if (input.command !== "smart-undo") {
          return
        }

        const maxFileSize = typeof options?.maxFileSize === "number" ? options.maxFileSize : undefined
        const result = await reverseOps(state, input.sessionID, maxFileSize)

        output.parts.length = 0
        output.parts.push({
          id: input.sessionID,
          sessionID: input.sessionID,
          messageID: input.sessionID,
          type: "text",
          text: result.summary,
        })
      },
    }
  },
}

export default plugin
