# Smart Undo Plugin Learnings

## Plugin API (V1)
- PluginModule interface requires `id` and `server` function
- `server(input: PluginInput, options?: PluginOptions)` returns `Promise<Hooks>`
- Hooks are keyed by event name as strings (e.g., `"tool.execute.before"`)
- Default export must be an object with `id` and `server` properties

## Hook Signatures
- `tool.execute.before`: `(input: {tool, sessionID, callID}, output: {args}) => Promise<void>`
  - Tool arguments are in `output.args`
- `tool.execute.after`: `(input: {tool, sessionID, callID, args}, output: {title, output, metadata}) => Promise<void>`
  - Tool arguments are in `input.args`
- `command.execute.before`: `(input: {command, sessionID, arguments}, output: {parts}) => Promise<void>`
  - Command parts are mutated in-place via `output.parts`

## Build Process
- Use `bun build src/index.ts --outdir dist --target bun` for single-file ES module output
- Built output preserves default export structure

## Auto-Discovery
- opencode scans `.opencode/{plugin,plugins}/*.{ts,js}` for local plugins
- Plugin files are resolved via `pathToFileURL` and loaded as ES modules
- No package.json or npm install needed for local file plugins

## Field Names
- Use `filePath` (not `path`) for file path fields in tool args

## Verification Approach
- Direct Bun test script can simulate plugin loading and hook invocation
- Full opencode CLI integration test would require interactive session or mocked dependencies

## State Module Learnings (Todo 2)

### L2.1: opencode data directory convention
- `packages/core/src/global.ts` defines `Path.data = path.join(xdgData!, "opencode")`
- On macOS with `xdg-basedir`, this resolves to `~/Library/Application Support/opencode/`
- The draft analysis suggested `~/.opencode/` but the actual convention uses XDG directories
- Plugin uses `xdg-basedir` directly to stay aligned with core

### L2.2: Fixed temp file names break concurrent saves
- Race condition discovered during test: 10 concurrent `save()` calls with same `.tmp` path → `ENOENT` on rename
- Root cause: Process A writes `.tmp`, Process B overwrites `.tmp`, Process A's rename fails because B already renamed it
- Fix: unique temp file name per save call

### L2.3: Bun test behavior with temp directories
- `beforeEach` + `afterEach` with `fs.mkdtemp` and `fs.rm(recursive: true)` works reliably for isolated test state
- `Math.random()` in temp file names is acceptable for test concurrency because each test gets its own directory

### L2.4: Type-only imports for test types
- `import type { WriteOp, EditOp, ... } from "./state"` keeps test bundle clean
- Bun's TypeScript support handles `.test.ts` files natively without pre-compilation

## Tracking Module Learnings (Todo 3)

### L3.1: Hook args location asymmetry
- `tool.execute.before` receives tool args in `output.args` (the 2nd parameter)
- `tool.execute.after` receives tool args in `input.args` (the 1st parameter)
- Easy to confuse — must be explicit about which hook uses which parameter

### L3.2: maxFileSize guard belongs in before hook
- The guard checks the CURRENT file content (`before.length`) before storing the snapshot
- If the file is too large, the snapshot is skipped and a `_skipped` sentinel is stored
- The after hook checks the sentinel and skips recording writes (but still records edits)
- This prevents memory bloat from large file snapshots while still allowing edit tracking

### L3.3: Interleaved calls require callID-keyed Map
- `pendingBefore` uses `Map<string, PendingBeforeEntry>` keyed by `callID`
- Multiple simultaneous tool calls to different files are correctly isolated
- After hook deletes the entry after processing to prevent memory leaks

### L3.4: Missing before hook must not crash
- When `tool.execute.after` runs without a matching `tool.execute.before`, `pendingBefore.get(callID)` returns `undefined`
- WriteOp correctly gets `before: null` (meaning "file didn't exist or we didn't snapshot it")
- StateStore still records the operation normally

### L3.5: EditOp does not need before snapshot
- EditOp stores only `old`, `new`, and `replaceAll` — the before file content is irrelevant
- Even when before snapshot is skipped due to maxFileSize, edit operations are still recorded
- This is different from WriteOp which requires before/after for full undo

### L3.6: Non-file tools are silently ignored
- Only `tool === "write" || tool === "edit"` are tracked
- Other tools (grep, bash, skill, etc.) pass through without touching state
- Filter check happens in both before and after hooks for consistency

## Apply Patch Tracking Learnings (Todo 4)

### L4.1: +++ regex alone misses deletes and moves
- Task specified `/^\+\+\+ (?:b\/)?(.+)$/gm` for before-hook path extraction
- For deletes (`--- a/path` + `+++ /dev/null`) the +++ line is `/dev/null` → no path captured
- For moves (`--- a/old` + `+++ b/new`) the +++ line gives the new path, not the old path
- Supplementary `---` regex (`/^--- (?:a\/)?(.+)$/gm`) is needed to capture source files for deletes/moves
- Using both regexes ensures before snapshots exist for all operation types

### L4.2: ApplyPatchOp structure for multi-file patches
- One `apply_patch` tool call produces exactly one `ApplyPatchOp` with `changes: ApplyPatchChange[]`
- Each change has `{ filePath, before, after, opType, movePath? }`
- `before: null` for newly created files; `after: null` for deleted files
- `movePath` is set only when `opType === "move"`
- Total `after` content size is checked by `StateStore.recordOp()` against `maxFileSize`

### L4.3: opType derivation from --- and +++ lines
- `--- /dev/null` + `+++ b/path` → `"add"`
- `--- a/path` + `+++ /dev/null` → `"delete"`
- `--- a/path` + `+++ b/path` (same path) → `"update"`
- `--- a/old` + `+++ b/new` (different paths) → `"move"` with `movePath = new`
- Parsing must handle multi-file patches where each file section starts with `---` and `+++`

### L4.4: Empty and malformed patches are safe
- Empty patch (no `+++` lines) → `extractFilePathsFromPatch` returns `[]` → before hook returns early
- After hook's `parsePatchOperations` also returns `[]` → no op recorded
- Malformed patch text (no `---`/`+++` lines) → same behavior: no crash, no op recorded
- Memory leak prevention: `pendingPatchBefore` entry is always deleted in after hook (even on early returns)

### L4.5: File size guard applies to both before and after snapshots
- Before hook: skip reading files where `content.length > maxFileSize` (don't store in `pendingPatchBefore`)
- After hook: skip reading files where `afterContent.length > maxFileSize` (don't include in `changes` array)
- If ALL changes are skipped due to size, no `ApplyPatchOp` is recorded
- Deletions bypass after-hook size check because `after = null` (no file to read)
