import fs from "fs/promises"
import os from "os"
import path from "path"
import { xdgData } from "xdg-basedir"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WriteOp {
  type: "write"
  filePath: string
  before: string | null
  after: string
}

export interface EditOp {
  type: "edit"
  filePath: string
  old: string
  new: string
  replaceAll: boolean
}

export interface ApplyPatchChange {
  filePath: string
  before: string | null
  after: string | null
  opType: "add" | "update" | "delete" | "move"
  movePath?: string
}

export interface ApplyPatchOp {
  type: "apply_patch"
  changes: ApplyPatchChange[]
}

export type Op = WriteOp | EditOp | ApplyPatchOp

export interface SessionState {
  ops: Op[]
  updatedAt: number
}

export interface State {
  sessions: Record<string, SessionState>
}

// ---------------------------------------------------------------------------
// StateStore
// ---------------------------------------------------------------------------

export interface StateStoreOptions {
  retentionDays?: number
  maxFileSize?: number
  stateFilePath?: string
}

function getDefaultStateFilePath(): string {
  const dataDir = xdgData
    ? path.join(xdgData, "opencode")
    : path.join(os.homedir(), ".opencode")
  return path.join(dataDir, "smart-undo-state.json")
}

function isWriteOp(op: Op): op is WriteOp {
  return op.type === "write"
}

function isApplyPatchOp(op: Op): op is ApplyPatchOp {
  return op.type === "apply_patch"
}

function getOpContentSize(op: Op): number {
  if (isWriteOp(op)) {
    return op.after.length
  }
  if (isApplyPatchOp(op)) {
    return op.changes.reduce((sum, change) => {
      return sum + (change.after?.length ?? 0)
    }, 0)
  }
  return 0
}

export class StateStore {
  private readonly retentionDays: number
  private readonly maxFileSize: number
  private readonly stateFilePath: string

  constructor(options: StateStoreOptions = {}) {
    this.retentionDays = options.retentionDays ?? 7
    this.maxFileSize = options.maxFileSize ?? 1_048_576
    this.stateFilePath = options.stateFilePath ?? getDefaultStateFilePath()
  }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------

  async load(): Promise<State> {
    const dir = path.dirname(this.stateFilePath)
    await fs.mkdir(dir, { recursive: true })

    let raw: string
    try {
      raw = await fs.readFile(this.stateFilePath, "utf-8")
    } catch (err) {
      if (isNodeError(err) && err.code === "ENOENT") {
        return { sessions: {} }
      }
      throw err
    }

    let parsed: State
    try {
      parsed = JSON.parse(raw) as State
    } catch (err) {
      if (!(err instanceof Error)) {
        throw err
      }
      const timestamp = Date.now()
      const corruptedPath = path.join(
        dir,
        `.corrupted-${timestamp}`
      )
      await fs.rename(this.stateFilePath, corruptedPath)
      return { sessions: {} }
    }

    // Validate shape minimally
    if (!parsed || typeof parsed !== "object" || !parsed.sessions) {
      const timestamp = Date.now()
      const corruptedPath = path.join(dir, `.corrupted-${timestamp}`)
      await fs.rename(this.stateFilePath, corruptedPath)
      return { sessions: {} }
    }

    // TTL cleanup
    const cutoff = Date.now() - this.retentionDays * 86_400_000
    const cleanedSessions: Record<string, SessionState> = {}
    for (const [sessionID, session] of Object.entries(parsed.sessions)) {
      if (session.updatedAt >= cutoff) {
        cleanedSessions[sessionID] = session
      }
    }

    return { sessions: cleanedSessions }
  }

  async save(state: State): Promise<void> {
    const dir = path.dirname(this.stateFilePath)
    await fs.mkdir(dir, { recursive: true })

    const tmpPath = `${this.stateFilePath}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), "utf-8")
    await fs.rename(tmpPath, this.stateFilePath)
  }

  // -------------------------------------------------------------------------
  // Operations
  // -------------------------------------------------------------------------

  async recordOp(sessionID: string, op: Op): Promise<void> {
    // Size limit check for WriteOp and ApplyPatchOp
    if ((isWriteOp(op) || isApplyPatchOp(op)) && getOpContentSize(op) > this.maxFileSize) {
      return
    }

    const state = await this.load()

    if (!state.sessions[sessionID]) {
      state.sessions[sessionID] = { ops: [], updatedAt: Date.now() }
    }

    state.sessions[sessionID].ops.push(op)
    state.sessions[sessionID].updatedAt = Date.now()

    await this.save(state)
  }

  async clearSession(sessionID: string): Promise<void> {
    const state = await this.load()
    delete state.sessions[sessionID]
    await this.save(state)
  }

  async getSession(sessionID: string): Promise<SessionState | undefined> {
    const state = await this.load()
    return state.sessions[sessionID]
  }

  getStateFilePath(): string {
    return this.stateFilePath
  }
}

// ---------------------------------------------------------------------------
// Factory (for plugin wiring)
// ---------------------------------------------------------------------------

export function createStateStore(options?: StateStoreOptions): StateStore {
  return new StateStore(options)
}

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err
}
