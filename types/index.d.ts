export type AccountUsage = {
  /** The part after `.codex-`: `1` for `%USERPROFILE%\.codex-1`. */
  account: string
  primaryPct: number | null
  /** Unix seconds. */
  primaryReset: number | null
  weeklyPct: number | null
  /** Unix seconds. */
  weeklyReset: number | null
  plan: string | null
  reached: string | null
  /** Epoch ms of the reading in the rollout file. */
  updatedAt: number | null
}

export type JobStatus = 'running' | 'done' | 'failed' | 'stopped' | 'lost'

export type Job = {
  id: string
  account: string
  /** The folder the caller named. */
  cwd: string
  /** The folder Codex runs in (a worktree's, or `cwd`). */
  workdir: string
  worktree: { repo: string; path: string; branch: string } | null
  /** Folder holding prompt.txt, run.cmd, log.txt, result.md, exit.txt. */
  dir: string
  prompt: string
  pid: number | null
  startedAt: number
  endedAt: number | null
  status: JobStatus
  exitCode: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'codex-usage': {
      usage: Shaped<AccountUsage[]>
      jobs: Shaped<Job[]>
      /** Keys of the warnings already shown: `<account>:<kind>:<resets_at>`. */
      warned: string[]
      /** The account whose details the band shows, or '' for none. */
      expanded: string
    }
  }
}
