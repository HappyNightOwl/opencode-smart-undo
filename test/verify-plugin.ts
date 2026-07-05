import type { PluginInput, PluginOptions, Hooks } from "@opencode-ai/plugin"

async function testPlugin() {
  console.log("=== Smart Undo Plugin Verification ===\n")

  // 1. Verify dist/index.js exists
  const fs = await import("fs")
  const distPath = new URL("../plugins/smart-undo/dist/index.js", import.meta.url).pathname
  if (!fs.existsSync(distPath)) {
    console.error("FAIL: dist/index.js does not exist")
    process.exit(1)
  }
  console.log("PASS: dist/index.js exists")

  // 2. Load the plugin module
  const pluginModule = await import("../plugins/smart-undo/dist/index.js")
  console.log("PASS: Plugin module loaded")

  // 3. Check default export structure
  const defaultExport = pluginModule.default
  if (!defaultExport || typeof defaultExport.server !== "function") {
    console.error("FAIL: Plugin default export missing server function")
    process.exit(1)
  }
  console.log("PASS: Plugin default export has server function")

  if (!defaultExport.id) {
    console.error("FAIL: Plugin default export missing id")
    process.exit(1)
  }
  console.log("PASS: Plugin has id:", defaultExport.id)

  // 4. Call server() to get hooks
  const mockInput: PluginInput = {
    client: {} as any,
    project: {} as any,
    directory: "/test",
    worktree: "/test",
    experimental_workspace: {
      register: () => {},
    },
    serverUrl: new URL("http://localhost:3000"),
    $: {} as any,
  }

  const hooks: Hooks = await defaultExport.server(mockInput, {})
  console.log("PASS: server() returned hooks")

  // 5. Verify required hooks exist
  const requiredHooks = ["tool.execute.before", "tool.execute.after", "command.execute.before"]
  for (const hookName of requiredHooks) {
    if (typeof hooks[hookName as keyof Hooks] !== "function") {
      console.error(`FAIL: Hook ${hookName} is missing or not a function`)
      process.exit(1)
    }
    console.log(`PASS: Hook ${hookName} exists`)
  }

  // 6. Test tool.execute.before hook
  console.log("\n--- Testing tool.execute.before ---")
  await hooks["tool.execute.before"]!(
    { tool: "write", sessionID: "test-session", callID: "test-call-1" },
    { args: { filePath: "test.txt", content: "hello" } }
  )

  // 7. Test tool.execute.after hook
  console.log("\n--- Testing tool.execute.after ---")
  await hooks["tool.execute.after"]!(
    { tool: "write", sessionID: "test-session", callID: "test-call-1", args: { filePath: "test.txt", content: "hello" } },
    { title: "Write file", output: "done", metadata: {} }
  )

  // 8. Test command.execute.before hook
  console.log("\n--- Testing command.execute.before ---")
  await hooks["command.execute.before"]!(
    { command: "help", sessionID: "test-session", arguments: "" },
    { parts: [] }
  )

  console.log("\n=== All Verifications Passed ===")
}

testPlugin().catch((err) => {
  console.error("Verification failed:", err)
  process.exit(1)
})
