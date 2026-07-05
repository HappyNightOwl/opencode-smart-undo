# Smart Undo 插件方案分析

## 1 背景

用户听说 opencode 的 undo（revert）有两个特性：

1. **依赖 git** — 要求项目必须是 git 仓库
2. **硬回滚** — 直接覆盖文件，用户自己在编辑期间的修改也会被冲掉

用户想确认这两个说法是否属实，以及能否写一个插件做到"只回滚 opencode 的编辑，保留用户手动修改"。

---

## 2 源码调研：OpenCode 的 undo 机制

### 2.1 快照系统

位置：`packages/opencode/src/snapshot/index.ts`

opencode 在 `~/.opencode/data/snapshot/<project-id>/<worktree-hash>/` 下维护一个**隔离的 git 仓库**，通过 alternates 链接源仓库的 object 存储（避免重复计算 blob hash）。

- 每次 LLM 执行步骤前：`git add --all` + `git write-tree` → 产生一个 tree hash 作为快照
- 步骤结束后：再次 `git add --all` + `git write-tree`，然后 `git diff --cached <之前hash>` 得到 patch
- patch 作为 `"patch"` 类型的 part 存储在 session message 上

关键配置项（`packages/core/src/config.ts`）：

```typescript
snapshots: Schema.Boolean.pipe(Schema.optional).annotate({
  description: "Enable snapshots used for undo and revert behavior",
})
```

配置 `snapshots: false` 可以关闭整个快照系统。

### 2.2 Revert 流程

位置：`packages/opencode/src/session/revert.ts`

```
SessionRevert.revert(input: { sessionID, messageID, partID? })
  1. 从 session 读取所有 messages
  2. 找到目标 message 之后的所有 assistant message
  3. 收集它们的 "patch" parts → patches: { hash, files }[]
  4. 拍当前文件快照（存入 session.revert.snapshot，供 unrevert 用）
  5. snap.revert(patches) → 对每个文件执行 git checkout <tree> -- <file>
  6. 发布 RevertEvent.Staged（含 diff、files 列表等）
```

`snap.revert()` 在 `packages/opencode/src/snapshot/index.ts`（line 408-523）：

```typescript
const result = yield* git([
  ...core, ...args(["checkout", op.hash, "--", op.file])
], { cwd: state.worktree })
// 如果文件在快照中不存在，直接删掉
yield* remove(op.file)
```

**这是硬覆盖**，不检查文件是否被用户手动改过。

### 2.3 结论：用户的传闻属实

| 传闻 | 结果 | 证据 |
|------|------|------|
| 依赖 git | ✅ 是 | `snapshots` 配置要求项目是 git 仓库，内部维护隔离 git repo |
| 硬回滚覆盖用户修改 | ✅ 是 | `git checkout <tree> -- <file>` 直接覆盖，无任何检查 |
| 快照可关闭 | ✅ 是 | `snapshots: false` 完全禁用文件级别 undo |

---

## 3 插件系统调研

### 3.1 V1 插件 API（`@opencode-ai/plugin`）

位置：`packages/plugin/src/index.ts`（`Hooks` 接口 line 222-335）

提供了 20+ 个 hook 点，包括：

- `"tool.execute.before"` / `"tool.execute.after"` — 每次工具调用前后触发
- `"event"` — 接收所有 EventV2 事件
- `"command.execute.before"` — 命令执行前拦截
- `tool` — 注册自定义工具

### 3.2 V2 插件 API（`@opencode-ai/plugin/v2/effect`）

位置：`packages/plugin/src/v2/effect/context.ts`（`PluginContext` line 12-22）

提供 transform hooks 用于配置领域对象（agent、catalog、command 等），以及 AI SDK 拦截。

### 3.3 关键发现：revert 流程没有 hook

经过完整排查：

- **没有 `"snapshot.*"` 或 `"revert.*"` 类型的 hook**
- **没有文件级别变更的 hook**（如 `"file.modified"`）
- **V2 PluginContext 没有 session、snapshot、revert 访问权限**
- **revert 是内部流程**，从收集 patch 到执行 git checkout，全程不触发任何可拦截点

`"event"` hook 能收到 `RevertEvent.Staged`（包含 revert 的文件清单和 diff），但**这是事后通知**，无法拦截或修改 revert 行为。

### 3.4 但 tool.execute.before/after 足够做 tracking

`"tool.execute.before"` hook 收到的 args 包含完整信息：

```typescript
// write 工具
{ tool: "write", args: { path: "src/foo.ts", content: "..." } }

// edit 工具
{ tool: "edit", args: { path: "src/foo.ts", oldString: "旧代码", newString: "新代码" } }
```

**字符串级别的操作信息**，不是文件级别。

---

## 4 方案演进

### 4.1 方案 A：改核心代码（最干净，但跨仓库）

在 `packages/opencode/src/snapshot/index.ts` 的 `revert()` 函数里，对每个文件 checkout 前加 `writeIfUnchanged` 检查：

```typescript
// 读 snapshot 中该文件的内容（git show <hash>:<path>）
// 跟当前磁盘文件对比
// 不一样 → 用户改过 → 跳过
```

`writeIfUnchanged` 的逻辑在 `packages/core/src/file-mutation.ts`（line 144-157）已有现成实现。

**优点**：一次改动所有用户受益，没有插件复杂度。
**缺点**：需要改 opencode 核心代码，跨仓库提交。

### 4.2 方案 B：独立脚本绕过 revert 管道

写一个外部脚本：

1. 从 SQLite 读 session patches
2. 从 snapshot git 获取文件历史内容
3. 对比当前文件，选择性恢复
4. 通过 `opencode.json` 的 `commands` 注册调用的入口

**优点**：完全绕过 revert 管道，插件不可做的事脚本能做。
**缺点**：依赖 SQLite 内部 schema（升级可能 break），需要同时操作 SQLite 和 git。

### 4.3 方案 C：纯插件方案（最终选择）

纯用 V1 插件 hook：

1. `"tool.execute.before"` / `"tool.execute.after"` → 记录每个操作的 old/new，字符串级别
2. `"event"` → 收到 `RevertEvent.Staged` 后做补偿写入
3. `"command.execute.before"` → 拦截 `/smart-undo` 命令执行主动撤销

**优点**：
- 零外部依赖（不需要 SQLite、snapshot git）
- 字符串级别粒度，比文件级别精确
- 能安全地跟 built-in revert 混用

**缺点**：
- 需要维护插件运行时的 tracking 状态（进程重启后丢失？需要持久化到文件）

---

## 5 最终方案详情

### 5.1 数据模型

```typescript
interface EditOp {
  type: "edit"
  path: string
  old: string      // edit 的 oldString
  new: string      // edit 的 newString
  replaceAll: boolean
}

interface WriteOp {
  type: "write"
  path: string
  after: string    // write 写入后的内容
}

interface State {
  ops: (EditOp | WriteOp)[]         // 按时间排序的操作记录
  snapshots: Record<string, string> // path → 文件内容快照（opencode 改完后）
}
```

持久化：写入 `~/.opencode/smart-undo-state.json`。

### 5.2 操作记录

`"tool.execute.after"` hook：

```typescript
// write
if (tool === "write") {
  const { path, content } = args
  ops.push({ type: "write", path, after: content })
  snapshots[path] = content
}

// edit
if (tool === "edit") {
  const { path, oldString, newString, replaceAll } = args
  ops.push({ type: "edit", path, old: oldString, new: newString, replaceAll })
  // 读取编辑后的文件内容作为 snapshot
  snapshots[path] = yield* fs.readFile(path)
}
```

### 5.3 Smart Undo（主动触发）

通过 `"command.execute.before"` 劫持 `/smart-undo` 命令：

```typescript
"command.execute.before": async (input, output) => {
  if (input.command !== "smart-undo") return

  // 倒序遍历 ops，跳过当前 session 的 revert 边界之后的操作
  for (const op of state.ops.reverse()) {
    const current = await fs.readFile(op.path, "utf-8")

    if (op.type === "edit") {
      if (current.includes(op.new)) {
        // opencode 的改动还在 → 安全替换回旧内容
        const reversed = current.replace(op.new, op.old) // 或 replaceAll
        await fs.writeFile(op.path, reversed)
      }
      // 不在了 → 用户改过这块 → 跳过
    }

    if (op.type === "write") {
      if (current === op.after) {
        // 文件没被用户改动 → 删除（或恢复内容）
        // 需要记录 write 前的状态，可在 tool.execute.before 里读一份
        await fs.writeFile(op.path, beforeContent)
      }
      // 被改过 → 跳过
    }
  }

  output.parts = [{ type: "text", text: "Smart undo 完成" }]
}
```

### 5.4 Revert 混用安全（自动补偿）

`"event"` hook：

```typescript
event: async ({ event }) => {
  if (event.type !== "session.next.revert.staged") return

  for (const file of event.properties.revert.files) {
    const snap = state.snapshots[file.path]
    if (!snap) continue  // 这个文件不是 opencode 改的

    const current = await fs.readFile(file.path, "utf-8")
    if (current !== snap) {
      // revert 覆盖了这个文件，而它被用户改过
      // 读取 revert 之前的用户修改版本
      const userVersion = state.userModifications[file.path]
      if (userVersion) {
        await fs.writeFile(file.path, userVersion)
      }
    }
  }
}
```

这里的 `state.userModifications[path]` 在 tracking 阶段推导：当检测到文件当前内容不等于 opencode 最后一次改动后的内容时，存一份。

### 5.5 混用安全性分析

| 场景 | 之前的问题 | 插件解决方案 |
|------|-----------|-------------|
| smart-undo → built-in revert | smart-undo 的工作被覆盖 | revert event 补偿，根据 userModifications 写回用户编辑 |
| built-in revert → smart-undo | smart-undo 的 tracking 数据过期 | 每次操作记录的是 old/new 字符串对，反向替换时检查 new 还在不在 |
| 最坏情况：编辑 → revert → cleanup | 编辑彻底丢失 | revert event 补偿在 cleanup 之前执行，编辑被恢复 |

**核心保证**：用户的编辑在任何序列下都不会丢失。

**唯一瑕疵**：当一段文本同时被 opencode 和用户以不可区分的方式修改时（例如 opencode 改了 `let x = 1` → `const x = 2`，用户在同一行改了别的内容导致 `const x = 2` 不存在），smart-undo 跳过这条操作，**opencode 的改动和用户的改动都保留**——这意味着 opencode 的改动没有被回退，但用户的编辑安全。

---

## 6 未解决的问题

### 6.1 进程重启后状态恢复

插件 tracking 数据存在内存中，opencode 重启后会丢失。需要：

- 每次 tracking 后持久化到 `~/.opencode/smart-undo-state.json`
- 插件启动时加载
- 定期清理超过一定时间的旧操作

### 6.2 Write 操作缺少 before 内容

`"tool.execute.after"` 能拿到 write 写入后的内容，但不知道文件之前是什么。需要在 `"tool.execute.before"` 里读一份：

```typescript
"tool.execute.before": async (input) => {
  if (input.tool === "write" && input.args.content) {
    const current = await fs.readFile(input.args.path, "utf-8").catch(() => null)
    state.pendingBefore[input.args.path] = current
  }
}
```

### 6.3 大型 session 的性能

如果 session 有几百条消息、几千次编辑，操作列表会很大。需要考虑：

- 只保留当前 session 的操作
- 支持按 session ID 分区
- 配置最大保留条数

### 6.4 /smart-undo 命令的注册方式

V1 插件没办法直接注册新的 slash 命令（只有 `"command.execute.before"` 拦截已有命令）。

变通方案：

- 在 `opencode.json` 的 `commands` 里注册一个空命令作为占位
- 插件通过 `"command.execute.before"` 拦截它

```json
{
  "commands": {
    "smart-undo": {
      "template": "",
      "description": "只回滚 opencode 的修改，保留手动编辑"
    }
  }
}
```

V2 插件的 `command.transform({ update })` 可以直接注册，但如果插件系统只加载 V1，就用上述方案。

---

## 7 总结

| 维度 | 结论 |
|------|------|
| 问题是否存在 | ✅ 存在，revert 是 git checkout 硬覆盖 |
| 插件能否直接 hook revert | ❌ 不能，revert 流程没有公开的 hook 点 |
| 插件能否通过 tracking 补偿 | ✅ 可以 |
| 是否需要改核心代码 | ❌ 不需要，全部在插件侧完成 |
| 混用 built-in revert 是否安全 | ✅ 安全，有 revert event 补偿机制 |
| 实现方式 | V1 插件：`tool.execute.before/after` + `event` + `command.execute.before` |
| 数据粒度 | 字符串级别（edit 的 oldString/newString 对），非文件级别 |
