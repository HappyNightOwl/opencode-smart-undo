# smart-undo-plugin - Work Plan

## TL;DR (For humans)

**What you'll get:** An opencode plugin that adds a `/smart-undo` command. When you run it, the plugin reverses all file changes opencode made during the current session (via write, edit, and apply_patch tools), but skips any file region you manually modified — so your edits are never lost.

**Why this approach:** opencode's built-in revert uses `git checkout` which hard-overwrites files, destroying user modifications. This plugin tracks opencode's tool operations at string-level (for edit) and file-level (for write/apply_patch), then reverses them selectively. It's a pure V1 plugin — no core code changes, no SQLite, no git internals. The user chose all-at-once undo (one command reverses everything) and command-only (no automatic interference with built-in revert).

**What it will NOT do:**
- It will NOT automatically compensate after built-in revert (you must run /smart-undo manually)
- It will NOT track shell commands (arbitrary `rm`/`cp`/`mv` can't be reversed at string level)
- It will NOT modify opencode's core source code
- It will NOT use V2 plugin APIs (not available to external plugins)

**Effort:** Medium
**Risk:** Medium — command.execute.before interception is via in-place array mutation (verified from source but needs runtime confirmation); apply_patch reversal is file-level (safe but coarse).
**Decisions to sanity-check:** (1) LLM is still invoked after /smart-undo (one wasted call, acceptable for V1). (2) apply_patch files modified by user are entirely skipped (not incrementally reversed). (3) State stored in ~/.opencode/smart-undo-state.json with 7-day TTL.

Your next move: approve to start implementation, or run a high-accuracy review first. Full execution detail follows below.

---

> TL;DR (machine): Medium effort, Medium risk — V1 opencode plugin tracking write/edit/apply_patch ops via tool.execute.before/after, /smart-undo command reverses all ops skipping user-modified regions, state persisted to JSON with 7-day TTL.

## Scope
### Must have
- V1 plugin (default export with `server()` returning `Hooks`) loadable from `opencode.json` as local path or via `.opencode/plugin/` auto-discovery
- Operation tracking for `write`, `edit`, and `apply_patch` tools via `tool.execute.before` + `tool.execute.after` hooks
- `/smart-undo` slash command (placeholder in `opencode.json` `commands`, intercepted via `command.execute.before`) that reverses ALL tracked ops in one shot
- String-level reversal for `edit` (replace `newString`→`oldString` only if `newString` still present)
- File-level reversal for `write` and `apply_patch` (restore `before` content only if `after` content unchanged)
- Skip any op where the file was user-modified (content doesn't match expected state)
- State persistence to `~/.opencode/smart-undo-state.json` with per-session partitioning and 7-day TTL
- Safe error handling: missing files, corrupted state, large files (>1MB skipped)

### Must NOT have (guardrails, anti-slop, scope boundaries)
- NO modifications to opencode core source code (`packages/opencode/*`, `packages/core/*`, etc.)
- NO V2 plugin API usage (V2 promise `command.transform` not loaded for external plugins — verified at `packages/opencode/src/plugin/index.ts:110-121`)
- NO SQLite access or direct snapshot git repo access
- NO event-hook-based auto-compensation for built-in revert (user chose command-only)
- NO shell tool tracking (arbitrary commands can't be reversed at string level)
- NO file watcher (V1 hooks don't support it)
- NO interactive/step-by-step undo (user chose all-at-once)
- NO hunk-level/incremental reversal for apply_patch (file-level only — safe but coarse)

## Verification strategy
> Zero human intervention - all verification is agent-executed.
- Test decision: tests-after + integration test (plugin must be loaded by opencode to test hooks; unit tests for state module)
- Framework: `bun test` for unit tests; manual opencode session for E2E (automated via test script)
- Evidence: `.omo/evidence/task-<N>-smart-undo-plugin.<ext>`

## Execution strategy
### Parallel execution waves

**Wave 1 (Foundation, 2 todos parallel):**
- Todo 1: Plugin scaffold + hook I/O verification
- Todo 2: State module (types, load/save, TTL, corruption recovery)

**Wave 2 (Tracking, 2 todos parallel, depends on Wave 1):**
- Todo 3: Write + edit tracking via tool.execute.before/after
- Todo 4: apply_patch tracking (multi-file, patchText parsing)

**Wave 3 (Command, 1 todo, depends on Wave 2):**
- Todo 5: /smart-undo command via command.execute.before

**Wave 4 (Integration, 2 todos, depends on Wave 3):**
- Todo 6: opencode.json config + plugin options
- Todo 7: E2E integration test (depends on Todo 6)

### Dependency matrix
| Todo | Depends on | Blocks | Can parallelize with |
| --- | --- | --- | --- |
| 1 | — | 3, 4, 5, 6 | 2 |
| 2 | — | 3, 4, 5 | 1 |
| 3 | 1, 2 | 5, 7 | 4 |
| 4 | 1, 2 | 5, 7 | 3 |
| 5 | 3, 4 | 6, 7 | — |
| 6 | 1, 5 | 7 | — |
| 7 | 3, 4, 5, 6 | — | — |

## Todos
> Implementation + Test = ONE todo. Never separate.
<!-- APPEND TASK BATCHES BELOW THIS LINE WITH edit/apply_patch - never rewrite the headers above. -->

- [x] 1. Plugin scaffold + hook I/O verification
  What to do / Must NOT do:
  - Create plugin package at `./plugins/smart-undo/` with: `package.json` (name, type module, exports `./server` → `./dist/index.js`), `tsconfig.json` (target ESNext, module ESNext, moduleResolution bundler), `src/index.ts`
  - `src/index.ts` default export: `{ server: async (input: PluginInput, options?: PluginOptions) => Hooks }` returning stub hooks that `console.log` on each hook invocation
  - Build: `bun build src/index.ts --outdir dist --target bun`
  - Create `.opencode/plugin/smart-undo.ts` OR add `"plugin": ["./plugins/smart-undo/dist/index.js"]` to `opencode.json` for dev
  - Verify: (a) plugin loads without error, (b) `tool.execute.before` fires on a write tool call, (c) async `fs.readFile` works inside the hook, (d) `command.execute.before` fires when a command is run
  - Must NOT implement tracking/undo logic yet — stubs only
  - Must NOT use V2 plugin API
  Parallelization: Wave 1 | Blocked by: — | Blocks: 3, 4, 5, 6
  References (executor has NO interview context):
  - Plugin type signature: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:74` — `export type Plugin = (input: PluginInput, options?: PluginOptions) => Promise<Hooks>`
  - PluginModule shape: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:76-80` — `export type PluginModule = { id?: string; server: Plugin; tui?: never }`
  - Hooks interface: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:222-335` — all hook signatures
  - tool.execute.before signature (line 266-269): `(input: { tool: string; sessionID: string; callID: string }, output: { args: any }) => Promise<void>` — **args in output (2nd param), NOT input**
  - tool.execute.after signature (line 274-281): `(input: { tool: string; sessionID: string; callID: string; args: any }, output: { title, output, metadata }) => Promise<void>` — **args in input (1st param)**
  - command.execute.before signature (line 262-265): `(input: { command: string; sessionID: string; arguments: string }, output: { parts: Part[] }) => Promise<void>`
  - Plugin loading (V1 only): `/Users/happyqq/Programming/opencode/packages/opencode/src/plugin/index.ts:110-121` — `applyPlugin` reads `readV1Plugin` → `default.server`
  - Module resolution: `/Users/happyqq/Programming/opencode/packages/opencode/src/plugin/shared.ts:272-303` — expects default export with `server` function
  - Auto-discovery: `/Users/happyqq/Programming/opencode/packages/opencode/src/config/plugin.ts:18-30` — scans `.opencode/plugin/` and `.opencode/plugins/` for `*.ts`/`*.js`
  - Local path resolution: `/Users/happyqq/Programming/opencode/packages/opencode/src/config/plugin.ts:42-60` — relative paths resolved against config file directory
  Acceptance criteria (agent-executable):
  - `ls ./plugins/smart-undo/dist/index.js` exists after build
  - `cat ./plugins/smart-undo/package.json` shows `"exports": { "./server": "./dist/index.js" }`
  - Running opencode with the plugin in config produces no plugin load errors in logs
  - A write tool call produces console.log output from both tool.execute.before and tool.execute.after hooks
  - A `/help` command produces console.log output from command.execute.before hook
  QA scenarios:
  - Happy: `bun build` succeeds → opencode starts → write tool call → hook logs appear → Evidence: `.omo/evidence/task-1-smart-undo-plugin.log`
  - Failure: introduce typo in index.ts → `bun build` fails → fix → rebuild → Evidence: `.omo/evidence/task-1-smart-undo-plugin-fail.log`
  Commit: Y | feat(scaffold): plugin package structure with stub hooks

- [x] 2. State module (types, load/save, TTL, corruption recovery)
  What to do / Must NOT do:
  - Create `src/state.ts` with:
    - `Op` union type: `WriteOp | EditOp | ApplyPatchOp`
    - `WriteOp`: `{ type: "write"; filePath: string; before: string | null; after: string }` (before=null means file didn't exist)
    - `EditOp`: `{ type: "edit"; filePath: string; old: string; new: string; replaceAll: boolean }`
    - `ApplyPatchOp`: `{ type: "apply_patch"; changes: ApplyPatchChange[] }` where `ApplyPatchChange = { filePath: string; before: string | null; after: string | null; opType: "add" | "update" | "delete" | "move"; movePath?: string }`
    - `SessionState`: `{ ops: Op[]; updatedAt: number }`
    - `State`: `{ sessions: Record<string, SessionState> }` (keyed by sessionID)
    - `StateStore` class or module with: `load(): Promise<State>`, `save(state: State): Promise<void>`, `recordOp(sessionID: string, op: Op): Promise<void>`, `clearSession(sessionID: string): Promise<void>`, `getSession(sessionID: string): SessionState | undefined`
  - State file path: `~/.opencode/smart-undo-state.json` (use `os.homedir()` + `/opencode-ai/smart-undo-state.json` or follow opencode's `Global.Path.data` convention — check `/Users/happyqq/Programming/opencode/packages/core/src/global.ts` for the data dir path)
  - `load()`: `fs.mkdir({recursive: true})` for parent dir → read file → `JSON.parse` in try/catch → if corrupted: rename to `.corrupted-<timestamp>`, return fresh `State` → TTL cleanup: remove sessions where `updatedAt < Date.now() - retentionDays * 86400000`
  - `save()`: atomic write — write to `~/.opencode/smart-undo-state.json.tmp` then `fs.rename` to final path
  - `recordOp()`: load → append op to `sessions[sessionID].ops` → set `updatedAt` → save (handle session not existing → create new)
  - File size limit: if `op.after.length > maxFileSize` (default 1048576 = 1MB), skip recording (return without saving). Apply to WriteOp and ApplyPatchOp.
  - Must NOT access SQLite or git
  - Must NOT use V2 APIs
  - Must NOT store full file content for edit ops (only old/new strings — already small)
  Parallelization: Wave 1 | Blocked by: — | Blocks: 3, 4, 5
  References:
  - PluginOptions type: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:68` — `export type PluginOptions = Record<string, unknown>`
  - Global.Path.data convention: check `/Users/happyqq/Programming/opencode/packages/core/src/global.ts` for data directory path pattern (likely `~/.opencode-ai/data/` or similar — verify)
  - Analysis data model: `smart-undo-plugin-analysis.md:169-188` (section 5.1) — use as reference but CORRECT field names (filePath not path) and ADD ApplyPatchOp
  Acceptance criteria:
  - `bun test src/state.test.ts` passes all tests
  - Test: load non-existent file → returns empty State `{ sessions: {} }`
  - Test: save then load → data round-trips correctly
  - Test: load corrupted JSON → returns empty State, corrupted file renamed to `.corrupted-*`
  - Test: session with `updatedAt` 8 days ago → removed on load (with default 7-day TTL)
  - Test: `recordOp` with 2MB after content → op NOT recorded (size limit)
  - Test: `recordOp` then `clearSession` → session removed from state
  - Test: concurrent `save()` calls → no corruption (atomic write)
  QA scenarios:
  - Happy: create state → save → load → verify round-trip → Evidence: `.omo/evidence/task-2-smart-undo-plugin.json`
  - Failure: truncate state.json mid-write → load → verify graceful recovery → Evidence: `.omo/evidence/task-2-smart-undo-plugin-fail.json`
  Commit: Y | feat(state): op tracking state module with persistence and TTL

- [x] 3. Write + edit tracking via tool.execute.before/after
  What to do / Must NOT do:
  - Create `src/tracking.ts` exporting `createTrackingHooks(state: StateStore, options: PluginOptions)` returning `{ "tool.execute.before"?, "tool.execute.after"? }`
  - Maintain `pendingBefore: Map<string, { filePath: string; before: string | null }>` keyed by `callID` (correlates before/after for same tool call)
  - `tool.execute.before` hook (signature: `(input, output) => Promise<void>`):
    - Filter: `input.tool === "write" || input.tool === "edit"` (skip other tools)
    - Read `output.args.filePath` (NOT `input.args` — args are in the 2nd parameter's `output` object)
    - Read current file content: `await fs.readFile(filePath, "utf-8").catch(() => null)` (null = file doesn't exist)
    - Store: `pendingBefore.set(input.callID, { filePath, before })`
    - For `edit`: also store `output.args.oldString`, `output.args.newString`, `output.args.replaceAll` in pendingBefore entry (needed in after hook, but after hook's `input.args` has them too — can read from there instead)
    - File size guard: if `before !== null && before.length > maxFileSize` → skip (don't store in pendingBefore)
  - `tool.execute.after` hook (signature: `(input, output) => Promise<void>`):
    - Filter: `input.tool === "write" || input.tool === "edit"`
    - Read `input.args` (args ARE in input for the after hook — 1st parameter)
    - For `write`: create `WriteOp { type: "write", filePath: input.args.filePath, before: pendingBefore.get(input.callID)?.before ?? null, after: input.args.content }`
    - For `edit`: create `EditOp { type: "edit", filePath: input.args.filePath, old: input.args.oldString, new: input.args.newString, replaceAll: input.args.replaceAll ?? false }`
    - Call `state.recordOp(input.sessionID, op)`
    - Clean up: `pendingBefore.delete(input.callID)`
  - Wire hooks into the plugin's `Hooks` return in `src/index.ts`
  - Must NOT use `input.args` in tool.execute.before (it's undefined there — args in `output.args`)
  - Must NOT use `output.args` in tool.execute.after (args in `input.args` there)
  - Must NOT use `args.path` — the field is `args.filePath`
  - Must NOT track shell, task, skill, or other non-file-mutating tools
  Parallelization: Wave 2 | Blocked by: 1, 2 | Blocks: 5, 7 | Can parallelize with: 4
  References:
  - tool.execute.before signature: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:266-269`
  - tool.execute.after signature: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:274-281`
  - tool.execute.before invocation: `/Users/happyqq/Programming/opencode/packages/opencode/src/session/tools.ts:102-106` — `plugin.trigger("tool.execute.before", { tool: item.id, sessionID, callID }, { args })`
  - write tool Parameters: `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/write.ts:20-25` — `{ content: Schema.String, filePath: Schema.String }` — field is `filePath` NOT `path`
  - edit tool Parameters: `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/edit.ts:47-56` — `{ filePath, oldString, newString, replaceAll? }`
  - callID is in both before and after input: verified at `plugin/src/index.ts:267,275`
  Acceptance criteria:
  - After a `write` tool call: `state.getSession(sessionID)?.ops` contains a `WriteOp` with correct `filePath`, `before` (prior content or null), `after` (== args.content)
  - After an `edit` tool call: `state.getSession(sessionID)?.ops` contains an `EditOp` with correct `filePath`, `old`, `new`, `replaceAll`
  - Two interleaved write calls to different files: both ops recorded with correct before/after (callID correlation works)
  - Write to a file > 1MB: op NOT recorded (size limit)
  - Non-file tools (e.g., `grep`, `glob`): no ops recorded
  QA scenarios:
  - Happy: mock tool.execute.before+after for write → verify WriteOp recorded → Evidence: `.omo/evidence/task-3-smart-undo-plugin.json`
  - Failure: tool.execute.after fires without matching before (callID mismatch) → op recorded with before=null → no crash → Evidence: `.omo/evidence/task-3-smart-undo-plugin-fail.json`
  Commit: Y | feat(tracking): write and edit op tracking via tool hooks

- [x] 4. apply_patch tracking (multi-file, patchText parsing)
  What to do / Must NOT do:
  - Extend `src/tracking.ts` to handle `apply_patch` tool
  - `tool.execute.before` for apply_patch:
    - Filter: `input.tool === "apply_patch"`
    - Read `output.args.patchText` (unified diff text)
    - Parse file paths from patchText: split by `\n`, find lines starting with `+++ `, extract path (strip `b/` prefix if present). Use regex: `/^\+\+\+ (?:b\/)?(.+)$/gm`
    - For each file path: read current content → store in `pendingBefore.set(callID, Map<filePath, before>)`
    - File size guard: skip files > maxFileSize
  - `tool.execute.after` for apply_patch:
    - Read `input.args.patchText` (in after hook, args in `input.args`)
    - Parse file paths AND operation types from patchText:
      - `--- /dev/null` + `+++ b/path` → opType "add" (file created)
      - `--- a/path` + `+++ /dev/null` → opType "delete" (file deleted)
      - `--- a/path` + `+++ b/path` (same path) → opType "update"
      - `--- a/old` + `+++ b/new` (different paths) → opType "move" (movePath = new path)
    - For each file: read current content (after the patch was applied) → this is `after`
    - Get `before` from `pendingBefore` map
    - Create `ApplyPatchOp { type: "apply_patch", changes: [{ filePath, before, after, opType, movePath? }] }`
    - Call `state.recordOp(sessionID, op)`
  - Handle multi-file patches: one apply_patch call → one ApplyPatchOp with N changes
  - Handle file deletion: `after = null` (file was deleted by the patch)
  - Handle file creation: `before = null` (file didn't exist before)
  - Must NOT import opencode's internal `Patch.parsePatch` (fragile internal dependency) — use standalone regex parsing
  - Must NOT skip apply_patch tracking (GPT models use apply_patch instead of write+edit — without tracking, GPT users have no smart-undo)
  - Must NOT attempt hunk-level tracking (file-level before/after only — safe but coarse)
  Parallelization: Wave 2 | Blocked by: 1, 2 | Blocks: 5, 7 | Can parallelize with: 3
  References:
  - apply_patch tool: `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/apply_patch.ts` — Parameters = `{ patchText: Schema.String }`
  - apply_patch fileChanges structure: `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/apply_patch.ts:58-68` — shows the multi-file, multi-type nature
  - apply_patch delete handling: `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/apply_patch.ts:246-249` — removes file for "delete" type
  - apply_patch move handling: `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/apply_patch.ts:235-248` — writes to movePath, removes filePath
  - Tool routing (which models use apply_patch): `/Users/happyqq/Programming/opencode/packages/opencode/src/tool/registry.ts:272-275` — GPT models use apply_patch INSTEAD of write+edit
  - Unified diff format: standard `--- a/path` / `+++ b/path` headers
  Acceptance criteria:
  - After a single apply_patch that updates 2 files: `ApplyPatchOp` has `changes` array with 2 entries, each with correct `filePath`, `before`, `after`
  - After apply_patch that creates a file: `changes` entry has `opType: "add"`, `before: null`, `after: <content>`
  - After apply_patch that deletes a file: `changes` entry has `opType: "delete"`, `before: <content>`, `after: null`
  - After apply_patch with no file changes (empty patch): no op recorded
  - Files > 1MB: skipped in `changes` array
  QA scenarios:
  - Happy: mock apply_patch with 2-file update patch → verify ApplyPatchOp with 2 changes → Evidence: `.omo/evidence/task-4-smart-undo-plugin.json`
  - Failure: malformed patchText (no +++ lines) → no ops recorded, no crash → Evidence: `.omo/evidence/task-4-smart-undo-plugin-fail.json`
  Commit: Y | feat(tracking): apply_patch multi-file op tracking with patchText parsing

- [x] 5. /smart-undo command via command.execute.before
  What to do / Must NOT do:
  - Create `src/undo.ts` exporting `reverseOps(state: StateStore, sessionID: string): Promise<UndoResult>` where `UndoResult = { reversed: number; skipped: number; errors: string[]; summary: string }`
  - `reverseOps` logic:
    - Load `session = state.getSession(sessionID)` — if no session or no ops → return `{ reversed: 0, skipped: 0, errors: [], summary: "No operations to undo." }`
    - Iterate ops in REVERSE order: `for (let i = session.ops.length - 1; i >= 0; i--)` (do NOT use `.reverse()` — it mutates in place; do NOT use `.toReversed()` unless runtime supports ES2023)
    - For each `EditOp`:
      - `try { current = await fs.readFile(op.filePath, "utf-8") } catch { skipped++; continue }` (file deleted/missing → skip)
      - Guard: `if (!op.new || op.new.length === 0) { skipped++; continue }` (empty newString → skip, can't safely reverse)
      - `if (current.includes(op.new))`: replace — if `op.replaceAll` use `current.split(op.new).join(op.old)` (replace all); else `current.replace(op.new, op.old)` (replace first only) → write file → `reversed++`
      - else: `skipped++` (op.new not found → user modified or already reversed)
    - For each `WriteOp`:
      - `try { current = await fs.readFile(op.filePath, "utf-8") } catch { skipped++; continue }`
      - `if (current === op.after)`: file unchanged by user → restore: if `op.before !== null` write `op.before` to file; else delete file → `reversed++`
      - else: `skipped++` (user modified the file)
    - For each `ApplyPatchOp`: iterate `changes` in REVERSE order:
      - For each change with `opType: "update"`: `try { current = await fs.readFile(change.filePath) } catch { skipped++; continue }` → `if (current === change.after)`: write `change.before` → `reversed++`; else `skipped++`
      - For `"add"` (file was created): `try { current = await fs.readFile(change.filePath) } catch { skipped++; continue }` → `if (current === change.after)`: delete file → `reversed++`; else `skipped++`
      - For `"delete"` (file was deleted): if file doesn't exist and `change.before !== null`: write `change.before` to `change.filePath` → `reversed++`; else `skipped++`
      - For `"move"`: if `change.movePath` exists and file exists at `movePath` and content matches `change.after`: move back to `change.filePath` with `change.before` content → `reversed++`; else `skipped++`
    - After all ops: `state.clearSession(sessionID)`
    - Return summary: `"Smart undo: reversed {reversed} operations, skipped {skipped} (user-modified or missing)."`
  - Wire into `command.execute.before` hook in `src/index.ts`:
    - `if (input.command !== "smart-undo") return` (only intercept /smart-undo)
    - Call `reverseOps(state, input.sessionID)`
    - Set output via IN-PLACE array mutation (NOT reassignment): `output.parts.length = 0; output.parts.push({ type: "text", text: result.summary })`
    - **Known limitation**: the LLM will still be invoked after this hook (prompt.ts:1465 calls prompt() unconditionally). The command template in opencode.json should instruct the LLM to just acknowledge briefly. This is acceptable for V1.
  - Must NOT use `output.parts = [...]` (reassignment ignored by caller — verified at `prompt.ts:1459-1463`, the local `parts` variable is not updated by reassignment)
  - Must NOT use `state.ops.reverse()` (mutates in place — use index-based reverse loop)
  - Must NOT crash on missing files (wrap all fs.readFile in try/catch)
  - Must NOT reverse ops from other sessions
  Parallelization: Wave 3 | Blocked by: 3, 4 | Blocks: 6, 7
  References:
  - command.execute.before signature: `/Users/happyqq/Programming/opencode/packages/plugin/src/index.ts:262-265`
  - command.execute.before invocation: `/Users/happyqq/Programming/opencode/packages/opencode/src/session/prompt.ts:1459-1463` — `plugin.trigger("command.execute.before", { command, sessionID, arguments }, { parts })`
  - prompt() called after hook: `/Users/happyqq/Programming/opencode/packages/opencode/src/session/prompt.ts:1465-1472` — LLM is invoked unconditionally after the hook
  - Command lookup (must exist in registry): `/Users/happyqq/Programming/opencode/packages/opencode/src/session/prompt.ts:1361` — `commands.get(input.command)` — if not found, returns error BEFORE the hook fires
  - Plugin trigger mechanism: `/Users/happyqq/Programming/opencode/packages/opencode/src/plugin/index.ts:290` — `yield* Effect.promise(async () => fn(input, output))` — output passed by reference, in-place mutations propagate
  - Part type: `{ type: "text", text: string }` — from `@opencode-ai/sdk` Part type
  Acceptance criteria:
  - After write→edit→/smart-undo: write reversed (file restored/deleted), edit reversed (newString→oldString), state session cleared
  - After write→user modifies file→/smart-undo: write skipped (current !== after), user's modification preserved
  - After edit→user modifies the edited region→/smart-undo: edit skipped (newString not found), user's modification preserved
  - After edit→user modifies a DIFFERENT region→/smart-undo: edit reversed (newString still present, replaced with oldString), user's modification in other region preserved
  - /smart-undo with no tracked ops: returns "No operations to undo." summary
  - /smart-undo when file was deleted by user: op skipped, no crash
  - /smart-undo with empty newString edit: op skipped (guard), no corruption
  - `output.parts` contains the summary text after the hook (verified via in-place mutation)
  QA scenarios:
  - Happy: write file → edit file → /smart-undo → verify both reversed, file content matches pre-write state → Evidence: `.omo/evidence/task-5-smart-undo-plugin.json`
  - Failure: write file → user modifies file → /smart-undo → verify write skipped, user's content preserved → Evidence: `.omo/evidence/task-5-smart-undo-plugin-fail.json`
  Commit: Y | feat(undo): /smart-undo command with selective op reversal

- [x] 6. opencode.json config + plugin options
  What to do / Must NOT do:
  - Create/update `opencode.json` in the project root with:
    ```json
    {
      "plugin": ["./plugins/smart-undo"],
      "commands": {
        "smart-undo": {
          "template": "The /smart-undo command was executed. The undo result is shown in the previous message. Respond with a brief one-line acknowledgment only.",
          "description": "Reverse opencode's edits, preserving your manual modifications"
        }
      }
    }
    ```
  - The `template` is non-empty to give the LLM context (since the LLM is still invoked after the hook — known limitation). The plugin pushes the actual undo summary to `output.parts` via in-place mutation.
  - Plugin options: read from `options` parameter in `server(input, options)` — support `{ retentionDays?: number (default 7), maxFileSize?: number (default 1048576) }`
  - Pass options to `StateStore` and tracking hooks
  - Create `.opencode/plugin/smart-undo.ts` as an alternative entry point for auto-discovery (re-exports from the built plugin) — OR rely on the `plugin` config field only
  - Must NOT register the command via V2 `command.transform` (not available to external plugins — verified at `plugin/index.ts:110-121`)
  - Must NOT use an empty template `""` (the LLM would see an empty user message — better to give it context)
  - Must NOT hardcode state file path — make it configurable via options
  Parallelization: Wave 4 | Blocked by: 1, 5 | Blocks: 7
  References:
  - Config schema (plugin field): `/Users/happyqq/Programming/opencode/packages/core/src/v1/config/config.ts:56` — `plugin: Schema.optional(Schema.mutable(Schema.Array(ConfigPluginV1.Spec)))`
  - Config schema (command field): `/Users/happyqq/Programming/opencode/packages/core/src/v1/config/config.ts:41-43` — `command: Schema.optional(Schema.Record(Schema.String, ConfigCommandV1.Info))`
  - Command Info schema: `/Users/happyqq/Programming/opencode/packages/core/src/v1/config/command.ts:5-13` — `{ template: Schema.String, description?, agent?, model?, variant?, subtask? }`
  - Plugin spec format: `/Users/happyqq/Programming/opencode/packages/core/src/v1/config/plugin.ts:8` — `Spec = Schema.Union([Schema.String, Schema.Tuple([Schema.String, Options])])` — string or [string, options]
  - Local path resolution: `/Users/happyqq/Programming/opencode/packages/opencode/src/config/plugin.ts:42-60`
  - Auto-discovery: `/Users/happyqq/Programming/opencode/packages/opencode/src/config/plugin.ts:18-30`
  Acceptance criteria:
  - `cat opencode.json` shows valid JSON with plugin and commands fields
  - `/smart-undo` appears in the TUI command autocomplete list
  - Running `/smart-undo` in the TUI dispatches to the plugin's command.execute.before hook (verified by console.log or undo summary output)
  - Plugin options `{ retentionDays: 3 }` in config → state TTL uses 3 days instead of 7
  QA scenarios:
  - Happy: opencode starts → type `/sm` in TUI → autocomplete shows `/smart-undo` → run it → undo summary appears → Evidence: `.omo/evidence/task-6-smart-undo-plugin.log`
  - Failure: invalid plugin path in config → opencode shows plugin load error → fix path → reload → Evidence: `.omo/evidence/task-6-smart-undo-plugin-fail.log`
  Commit: Y | feat(config): opencode.json with smart-undo command and plugin declaration

- [x] 7. E2E integration test
  What to do / Must NOT do:
  - Create `test/e2e.test.ts` (or `test/e2e.sh`) that:
    1. Starts an opencode session with the plugin loaded
    2. Has the LLM (or a simulated tool call) write a new file `test-fixture.txt` with content `"line1\nline2\nline3\n"`
    3. Has the LLM edit `test-fixture.txt`: replace `"line2"` with `"modified-line2"`
    4. Pauses LLM execution
    5. Manually modifies `test-fixture.txt`: changes `"line3"` to `"user-line3"` (simulating user edit in a different region)
    6. Runs `/smart-undo`
    7. Asserts: `test-fixture.txt` content == `"line1\nline2\nline3\n"` — wait, the user changed line3 to user-line3. After smart-undo: edit reversed (modified-line2 → line2), user's change preserved (user-line3 stays). So expected: `"line1\nline2\nuser-line3\n"`
    8. Asserts: state session is cleared (no ops remaining)
  - Also test the apply_patch path:
    1. Write file `test-patch.txt` with `"original\n"`
    2. apply_patch to change to `"patched\n"`
    3. User modifies to `"patched\nuser-extra\n"`
    4. /smart-undo → file unchanged (current !== after, user modified) — SKIPPED
    5. Reset, apply_patch without user modification → /smart-undo → file restored to `"original\n"`
  - Test missing file scenario:
    1. Write file `test-delete.txt`
    2. Delete the file manually
    3. /smart-undo → op skipped (file not found), no crash
  - Must NOT test shell tool tracking (out of scope)
  - Must NOT test auto-compensation (removed from scope)
  - Must NOT require human intervention (automated)
  Parallelization: Wave 4 | Blocked by: 3, 4, 5, 6 | Blocks: —
  References:
  - All previous todos
  - opencode TUI: `/Users/happyqq/Programming/opencode/packages/tui/`
  - opencode CLI: `/Users/happyqq/Programming/opencode/packages/cli/`
  Acceptance criteria:
  - `bun test test/e2e.test.ts` passes (or `bash test/e2e.sh` exits 0)
  - Write→edit→user-modify-different-region→/smart-undo: edit reversed, user change preserved
  - Write→user-modify-same-file→/smart-undo: write skipped, user content preserved
  - apply_patch without user mod→/smart-undo: file restored
  - Missing file→/smart-undo: op skipped, no crash
  QA scenarios:
  - Happy: full write→edit→user-modify→/smart-undo flow → verify selective reversal → Evidence: `.omo/evidence/task-7-smart-undo-plugin.log`
  - Failure: state.json deleted between tracking and undo → /smart-undo returns "No operations to undo." (graceful) → Evidence: `.omo/evidence/task-7-smart-undo-plugin-fail.log`
  Commit: Y | test(e2e): integration test for smart-undo selective reversal

## Final verification wave
> Runs in parallel after ALL todos. ALL must APPROVE. Surface results and wait for the user's explicit okay before declaring complete.
- [ ] F1. Plan compliance audit — verify all 7 todos implemented, all references checked, all acceptance criteria met
- [ ] F2. Code quality review — check for type safety (no `as any`, no `@ts-ignore`), error handling (no empty catch), proper cleanup (pendingBefore map, state file handles)
- [ ] F3. Real manual QA — run opencode with plugin, perform write+edit+user-modify+/smart-undo flow, verify selective reversal works in a real session
- [ ] F4. Scope fidelity — verify no core code changes, no V2 API, no shell tracking, no auto-compensation, no interactive undo

## Commit strategy
- One commit per todo (7 commits total)
- Commit message format: `<type>(<scope>): <summary>` (e.g., `feat(scaffold): plugin package structure with stub hooks`)
- Branch: `feature/smart-undo-plugin`
- Do NOT push or create PR without explicit user request

## Success criteria
1. `/smart-undo` command appears in opencode TUI and executes when invoked
2. After opencode writes and edits files, `/smart-undo` reverses those changes
3. User manual modifications to the same files are preserved (not overwritten by smart-undo)
4. State persists across opencode restarts (within 7-day TTL)
5. Missing files, corrupted state, and large files are handled gracefully (no crashes)
6. No modifications to opencode core source code
7. Plugin loads as a V1 external plugin from `opencode.json` or `.opencode/plugin/`
