import type { PluginModule, Hooks } from "@opencode-ai/plugin"

const plugin: PluginModule = {
  id: "smart-undo",
  async server(_input: any, _options?: any): Promise<Hooks> {
    return {
      "tool.execute.before": async (input, _output) => {
        console.log("[smart-undo] tool.execute.before", input.tool)
      },
      "tool.execute.after": async (input, _output) => {
        console.log("[smart-undo] tool.execute.after", input.tool)
      },
      "command.execute.before": async (input, _output) => {
        if (input.command !== "smart-undo") return
        console.log("[smart-undo] command.execute.before", input.command)
      },
    }
  },
}

export default plugin
