# Smart Undo Plugin Decisions

## Architecture Decisions

### Plugin Structure
- **Decision**: Use `@local/smart-undo` as package name for local plugin
- **Rationale**: Follows opencode convention for scoped local packages

### Build Target
- **Decision**: Use `bun build --target bun` instead of tsc
- **Rationale**: Single-file bundled output, no external dependencies, compatible with opencode's Bun runtime

### Hook Implementation
- **Decision**: Implement stub hooks with console.log only
- **Rationale**: Wave 1 foundation task; tracking/undo logic deferred to later waves
- **Status**: Implemented and verified

### File Path Field Naming
- **Decision**: Use `filePath` consistently in args objects
- **Rationale**: Matches opencode conventions and task requirements

### Re-export Strategy
- **Decision**: Create `.opencode/plugin/smart-undo.ts` that imports from built dist
- **Rationale**: Enables auto-discovery while keeping source in `plugins/smart-undo/`

### Verification Strategy
- **Decision**: Use Bun test script for automated verification
- **Rationale**: Non-interactive environment; script simulates opencode's plugin loading and hook invocation
- **Evidence**: Saved to `.omo/evidence/task-1-smart-undo-plugin.log`

## State Module Decisions (Todo 2)

### D2.1: State file path follows opencode convention
- Verified `packages/core/src/global.ts:11` — `Path.data = path.join(xdgData!, "opencode")`
- Adjusted from task's suggested `~/.opencode-ai/` to actual convention: `path.join(xdgData, "opencode", "smart-undo-state.json")`
- Fallback: `os.homedir() + "/.opencode/smart-undo-state.json"` when xdgData is unavailable
- Added `xdg-basedir@5.1.0` as plugin dependency to match core

### D2.2: Atomic save uses unique temp file names
- Initial implementation used fixed `.tmp` suffix → concurrent saves caused `ENOENT` on rename
- Changed to `.tmp-${Date.now()}-${random}` to eliminate race condition between multiple `save()` calls
- Verified with test: 10 concurrent `save()` calls → all parseable, no corruption

### D2.3: Size limit applies only to WriteOp and ApplyPatchOp
- EditOp stores only old/new strings (inherently small) → no size check needed
- WriteOp: checks `after.length` against `maxFileSize`
- ApplyPatchOp: sums `after.length` across all changes
- Skipped ops are silently dropped (no error thrown) to avoid blocking tool execution

### D2.4: TTL cleanup runs on every `load()`
- Default retention: 7 days (604800000 ms)
- Sessions with `updatedAt < now - retentionDays * 86400000` are filtered out
- Corrupted JSON → rename to `.corrupted-<timestamp>` in same directory → return fresh State
- Invalid shape (missing `sessions` key) → same corruption recovery path

### D2.5: `getSession()` takes `State` parameter
- Design choice: `getSession(sessionID, state)` instead of `getSession(sessionID): Promise<...>`
- Rationale: caller already has loaded State from `load()` or `recordOp()` chain; avoids second disk read
- `recordOp()` internally loads, mutates, saves — but for read-only access, pass the State object

## State Module Decision Update (Post-Review)

### D2.5 revised: `getSession()` is async and loads state internally
- Changed from `getSession(sessionID, state)` to `async getSession(sessionID): Promise<SessionState | undefined>`
- Rationale: callers (e.g., `undo.ts`, tests) do not need to manage a `State` object; the store owns persistence semantics
- Avoids leaking the internal `State` shape and makes the API easier to consume

## Apply Patch Tracking Decisions (Todo 4)

### D4.1: Separate pending maps for different tool types
- `pendingBefore`: `Map<callID, PendingBeforeEntry>` for write/edit tools
- `pendingPatchBefore`: `Map<callID, Map<filePath, before>>` for apply_patch tool
- Rationale: apply_patch needs multiple file snapshots per callID, while write/edit need single-file metadata
- Keeps data structures simple and type-safe without over-generalizing

### D4.2: Regex-based patch parsing (no opencode internals)
- Decision: Use standalone regexes per task spec instead of importing `Patch.parsePatch` from opencode
- Before hook: `+++` regex primary, supplemented with `---` regex for deletes/moves
- After hook: `---` and `+++` line pairing to derive opType
- Rationale: avoids coupling to opencode core internals; plugin remains self-contained

### D4.3: Changes array excludes oversized files
- If a file's after-content exceeds `maxFileSize`, that specific change is omitted from `changes` array
- If ALL changes in a patch are oversized, no `ApplyPatchOp` is recorded at all
- Rationale: consistent with WriteOp size guard; prevents state bloat from large file patches
- Deletions automatically bypass size check (no file to read)

### D4.4: Absolute paths in test patch text
- Tests use absolute paths directly in patch text (no `a/` or `b/` prefixes)
- Rationale: `fs.readFile` in hooks receives extracted paths as-is; absolute paths avoid working-directory ambiguity
- Production patches from opencode use relative paths with `a/`/`b/` prefixes, but the regex handles both

### D4.5: Move operation before snapshot behavior
- For moves (`--- a/old` + `+++ b/new`), before hook reads both `old` and `new` paths
- `new` path typically doesn't exist yet → snapshot is `null`
- `old` path exists → snapshot is the original content
- After hook uses `filePath = oldPath` and `movePath = newPath`, with before content from the old path snapshot
- Rationale: enables undo to restore the original file at its original location
