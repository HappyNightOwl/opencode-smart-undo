import type { PluginModule, Hooks, PluginOptions } from "@opencode-ai/plugin"
import { createStateStore, type StateStoreOptions } from "./state"
import { createTrackingHooks } from "./tracking"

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
        output.parts.length = 0
        output.parts.push({
          type: "text",
          text: "smart-undo not implemented yet",
        })
      },
    }
  },
}

export default plugin
