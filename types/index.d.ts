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

/** One Antigravity CLI quota, as `agy usage --json` gives it. */
export type AgyLimit = {
  /** The model group, e.g. `Gemini` or `Claude and GPT`. */
  group: string
  /** `5h`, `tuần`, or the name agy gives the window; null when not given. */
  window: string | null
  usedPct: number | null
  /** What is left as agy wrote it (a percent or `left/total`), when it gave one. */
  left: string | null
  /** Unix seconds. */
  resetAt: number | null
}

export type AgyUsage = {
  limits: AgyLimit[]
  /** Epoch ms of the reading; null before the first. */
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
      /** The last Antigravity CLI reading; no limits when agy is missing or not signed in. */
      agy: Shaped<AgyUsage>
      /** Keys of the warnings already shown: `<account>:<kind>:<resets_at>`. */
      warned: string[]
      /** The account whose details the band shows, or '' for none. */
      expanded: string
    }
  }
}
