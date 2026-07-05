---
slug: smart-undo-plugin
status: plan-written
intent: clear
review_required: false
pending-action: await user decision (start work vs high-accuracy review)
approach: V1 plugin (external, loaded from opencode.json) using tool.execute.before/after for op tracking (write+edit+apply_patch), /smart-undo placeholder command intercepted via command.execute.before (in-place parts mutation). No revert compensation, no core code changes, no V2, no SQLite.
---

# Draft: smart-undo-plugin

## Components (topology ledger)
- C1 | Op tracking (record write/edit/apply_patch ops) | active | packages/plugin/src/index.ts:266-281; packages/opencode/src/session/tools.ts:102-106
- C2 | /smart-undo command (reverse ops, skip user-modified) | active | packages/plugin/src/index.ts:262-265; packages/opencode/src/session/prompt.ts:1355-1463
- C3 | Revert compensation (restore user edits after built-in revert) | active | packages/plugin/src/index.ts:224; packages/schema/src/session-event.ts:434-446
- C4 | State persistence (survive process restart) | active | ~/.opencode/smart-undo-state.json
- C5 | Plugin packaging (local plugin in opencode.json) | active | packages/opencode/src/plugin/loader.ts:110-121; packages/opencode/src/config/plugin.ts:18-30

## Open assumptions (announced defaults)
- Language/runtime | TypeScript + Bun (matches opencode ecosystem) | repo is TS monorepo | reversible
- Plugin distribution | Local path in opencode.json `"plugin": ["./plugins/smart-undo"]` | dev workflow; npm publish later | reversible
- Command registration | Placeholder command in opencode.json `commands` + command.execute.before interception | V1 external plugins CANNOT register commands (verified: applyPlugin only reads V1, V2 promise not loaded for externals) | not reversible (only path)
- State location | ~/.opencode/smart-undo-state.json | matches Global.Path.data convention | reversible
- State retention | Per-session, 7-day TTL cleanup | balances disk/memory vs usefulness | reversible
- apply_patch tracking | File-level before/after content (not string-level) | apply_patch uses unified diff text, parsing hunks is complex; file-level is simpler and handles the GPT-model case | reversible
- shell tool | NOT tracked | arbitrary commands can't be reversed at string level; out of scope | reversible
- Event monitoring | Listen for both `session.next.revert.staged` AND `Session.Event.Diff` | two revert code paths exist (core stage vs opencode SessionRevert.revert); exact filtering verified during impl | reversible

## Findings (cited - path:lines)

### VERIFIED from analysis + explore agents
- packages/plugin/src/index.ts:222-335 — V1 Hooks interface. event, tool.execute.before, tool.execute.after, command.execute.before all exist.
  - line 266-269: tool.execute.before — args in OUTPUT (mutable): `(input: {tool, sessionID, callID}, output: {args: any})`. Plugin reads `output.args`.
  - line 274-281: tool.execute.after — args in INPUT: `(input: {tool, sessionID, callID, args: any}, output: {...})`.
  - line 224: event hook — `(input: {event: Event}) => Promise<void>`.
  - line 262-265: command.execute.before — `(input: {command, sessionID, arguments}, output: {parts: Part[]})`.
- packages/opencode/src/session/tools.ts:102-106 — tool.execute.before invocation site: `plugin.trigger("tool.execute.before", {tool, sessionID, callID}, {args})`.
- packages/opencode/src/snapshot/index.ts:408-524 — revert() = hard `git checkout <hash> -- <file>` (line 427), delete if missing (line 442). No user-mod check. Analysis accurate.
- packages/opencode/src/snapshot/index.ts:14-17 — Patch = {hash, files: string[]}.
- packages/opencode/src/snapshot/index.ts:169 — config key is `snapshot` (singular), NOT `snapshots`.
- packages/schema/src/session-event.ts:434-446 — RevertEvent.Staged type = `"session.next.revert.staged"`, schema: {timestamp, sessionID, revert: Revert.State}.
- packages/schema/src/revert.ts:8-24 — Revert.State = {messageID, partID?, snapshot?, diff?, files?: FileDiff[]}. FileDiff = {path, status, additions, deletions, patch}.
- packages/core/src/session/revert.ts:60-96 — core stage() does snapshot.restore() THEN publishes RevertEvent.Staged. Event is POST disk changes.
- packages/opencode/src/session/revert.ts — SessionRevert.revert uses snap.revert(patches), publishes Session.Event.Diff (NOT RevertEvent.Staged). TWO revert code paths exist.
- packages/opencode/src/tool/write.ts:20-25 — write Parameters = {content: String, filePath: String}. Field is `filePath` NOT `path`.
- packages/opencode/src/tool/edit.ts:47-56 — edit Parameters = {filePath, oldString, newString, replaceAll?}. Field is `filePath` NOT `path`.
- packages/opencode/src/tool/apply_patch.ts — apply_patch Parameters = {patchText} (unified diff text).
- packages/opencode/src/tool/registry.ts:218-235,272-275 — file-mutating tools: write, edit, apply_patch, shell. Tool routing: GPT models use write+edit OR apply_patch (not both).
- packages/opencode/src/plugin/index.ts:110-121 — applyPlugin() only reads V1 (readV1Plugin → default.server). V2 promise NOT loaded for external plugins.
- packages/opencode/src/plugin/loader.ts:136-145 — external plugins loaded via `import(row.entry)` then applyPlugin.
- packages/opencode/src/plugin/shared.ts:272-303 — readV1Plugin expects default export with `server` function.
- packages/opencode/src/config/plugin.ts:18-30 — auto-discovery: .opencode/plugin/ and .opencode/plugins/ dirs, *.ts/*.js.
- packages/core/src/v1/config/config.ts:41-43,56 — config schema: `command` field (Record<string, Info>), `plugin` field (Array<string | [string, Options]>).
- packages/core/src/v1/config/command.ts:5-13 — Command Info = {template, description?, agent?, model?, variant?, subtask?}.
- packages/opencode/src/session/prompt.ts:1355-1463 — command() flow: lookup command (not found → error), resolve template, fire command.execute.before (line 1459), then prompt().
- packages/plugin/src/v2/promise/plugin.ts — V2 promise define({id, setup}) exists but NOT loaded for external plugins.
- packages/plugin/src/v2/promise/context.ts:12-22 — V2 PluginContext has command.transform but only for internal plugins.

### CORRECTIONS to analysis
1. Tool args field is `filePath`, NOT `path` (write.ts:20-25, edit.ts:47-56).
2. tool.execute.before: args in `output.args` (2nd param), NOT `input.args` (plugin/src/index.ts:266-269).
3. Config key is `snapshot` (singular), NOT `snapshots` (snapshot/index.ts:169).
4. apply_patch tool exists and is used by GPT models — analysis didn't mention it.
5. Two revert code paths: core stage() publishes RevertEvent.Staged; opencode SessionRevert.revert publishes Session.Event.Diff. Analysis only mentioned RevertEvent.Staged.
6. V2 promise command.transform exists but is NOT available to external plugins — V1 + placeholder command is the only path.

## Decisions (with rationale)
- D1: V1 plugin (not V2) — V2 promise not loaded for external plugins (verified). V1 has all needed hooks.
- D2: Placeholder command in opencode.json + command.execute.before interception — only way to get /smart-undo in V1.
- D3: String-level tracking for edit (oldString/newString), file-level for write and apply_patch (before/after content) — edit needs string precision for partial reversal; write/apply_patch use file-level (simpler, apply_patch diff parsing is complex).
- D4: Listen for both revert event types — two code paths exist, filter at runtime.
- D5: Local plugin path for dev, npm later — matches dev workflow.

## Scope IN
- V1 plugin: tool.execute.before/after tracking (write + edit + apply_patch)
- /smart-undo command via placeholder + command.execute.before
- Event-driven revert compensation (restore user edits after built-in revert)
- State persistence to ~/.opencode/smart-undo-state.json with per-session + 7-day TTL
- Safe mixing with built-in revert

## Scope OUT (Must NOT have)
- No modifications to opencode core source code
- No SQLite access, no direct snapshot git repo access
- No V2 plugin API (not available to external plugins)
- No shell tool tracking (arbitrary commands, can't reverse at string level)
- No file watcher (V1 hooks don't support it)

## Resolved forks (user decisions)
- Q1: smart-undo granularity → **All-at-once** (one /smart-undo reverses all tracked ops)
- Q2: auto-compensation → **/smart-undo command only** (NO event hook compensation; built-in revert works as normal)

## Component updates (post-decision)
- C3 (revert compensation) → REMOVED. No event hook needed.
- Plugin only needs: tool.execute.before/after tracking + /smart-undo command + state persistence.

## Approval gate
status: approved
approach: V1 plugin with 2 mechanisms (op tracking, /smart-undo command). No revert compensation. Proceeding to Metis gap analysis + plan generation.

## Metis gap analysis (completed)
Key findings + resolutions:
- BLOCKER 1.1: command.execute.before can't cleanly intercept (output.parts reassignment ignored). Resolution: use IN-PLACE array mutation (output.parts.length=0; push). LLM still invoked — accept as known limitation. Template set to minimal acknowledgment instruction.
- BLOCKER 2.1/2.2: apply_patch is multi-file (add/update/delete/move). Resolution: add ApplyPatchOp with per-file change array. Parse patchText for file paths via +++ headers.
- BLOCKER 6.1: apply_patch file-level reversal not incremental. Resolution: file-level skip-on-any-modification is SAFE (never corrupts). Document limitation: user modification → entire file skipped.
- MAJOR 2.3: callID correlation needed. Resolution: pendingBefore Map<callID, {filePath, beforeContent}>.
- MAJOR 2.4/6.2: edit string reversal unsafe (substring collision, empty string). Resolution: add guards (non-empty check, context-based matching, replaceAll handling).
- MAJOR 6.3: missing files crash. Resolution: try/catch, skip missing files.
- MINOR 6.4: reverse() mutates in place. Resolution: use toReversed() or index loop.
- MINOR 2.5: state.json bloat. Resolution: skip files > 1MB.
- MINOR 2.6/2.7: concurrent writes + corruption. Resolution: atomic writes (temp+rename), validate on load, backup corrupted.
- MINOR 4.5: ~/.opencode/ might not exist. Resolution: mkdir recursive on init.
- MAJOR 1.3: "safe mixing" scope contradiction. Resolution: redefine as "/smart-undo checks current content before reversing; won't corrupt or duplicate. Built-in revert may lose user edits (known, user accepted)."
