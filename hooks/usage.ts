import type { EngineInterface } from 'claude-code'

/** What these readers need of `$`: its file system. */
export type FsOnly = Pick<EngineInterface, 'fs'>

import type { AccountUsage } from '../types'

// Reading Codex rate limits from the rollout files each account writes.
// The numbers are those of the account's last run: Codex is not asked.

type Window = { used_percent?: number; window_minutes?: number; resets_at?: number } | null
type RateLimits = {
  primary?: Window
  secondary?: Window
  plan_type?: string | null
  rate_limit_reached_type?: string | null
}

export type RateLimitReading = {
  primaryPct: number | null
  primaryReset: number | null
  weeklyPct: number | null
  weeklyReset: number | null
  plan: string | null
  reached: string | null
  updatedAt: number | null
}

const TAIL_BYTES = 256 * 1024

/** The last `rate_limits` a rollout file's text holds, or null. */
export function parseRateLimits(text: string): RateLimitReading | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? ''
    if (!line.includes('"rate_limits":{')) continue
    let row: { timestamp?: string; payload?: { rate_limits?: RateLimits | null } }
    try {
      row = JSON.parse(line)
    } catch {
      continue // a line cut by the tail read, or one being written
    }
    const r = row.payload?.rate_limits
    if (!r || (!r.primary && !r.secondary)) continue
    const at = row.timestamp ? Date.parse(row.timestamp) : NaN
    return {
      primaryPct: r.primary?.used_percent ?? null,
      primaryReset: r.primary?.resets_at ?? null,
      weeklyPct: r.secondary?.used_percent ?? null,
      weeklyReset: r.secondary?.resets_at ?? null,
      plan: r.plan_type ?? null,
      reached: r.rate_limit_reached_type ?? null,
      updatedAt: Number.isFinite(at) ? at : null,
    }
  }
  return null
}

/** Joins with `/` when the first part is a POSIX path (a cloud session's Linux home), else `\`. */
export function joinPath(...parts: string[]): string {
  if (parts[0]?.startsWith('/')) return parts.join('/').replace(/\/{2,}/g, '/')
  return parts.join('\\').replace(/\\{2,}/g, '\\')
}

async function listDirs($: FsOnly, path: string): Promise<string[]> {
  try {
    const entries = await $.fs.list(path)
    return entries.filter(x => x.kind === 'dir').map(x => x.name).sort().reverse()
  } catch {
    return []
  }
}

/** The account folders under the home folder: `.codex-<name>` holding `auth.json`. */
export async function findAccounts($: FsOnly, home: string): Promise<string[]> {
  const names: string[] = []
  for (const dir of await listDirs($, home)) {
    const m = /^\.codex-(.+)$/.exec(dir)
    if (!m?.[1]) continue
    if (await $.fs.exists(joinPath(home, dir, 'auth.json')).catch(() => false)) names.push(m[1])
  }
  return names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

/** Rollout files of the newest days, newest write first. */
async function recentRollouts($: FsOnly, sessions: string, days = 3) {
  const files: { path: string; mtimeMs: number; size: number }[] = []
  let seen = 0
  outer: for (const y of await listDirs($, sessions)) {
    for (const m of await listDirs($, joinPath(sessions, y))) {
      for (const d of await listDirs($, joinPath(sessions, y, m))) {
        const dir = joinPath(sessions, y, m, d)
        const entries = await $.fs.list(dir).catch(() => [])
        for (const f of entries) {
          if (f.kind === 'file' && /^rollout-.*\.jsonl$/.test(f.name))
            files.push({ path: joinPath(dir, f.name), mtimeMs: f.mtimeMs, size: f.size })
        }
        if (++seen >= days) break outer
      }
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export async function readAccountUsage(
  $: FsOnly,
  home: string,
  account: string,
): Promise<AccountUsage> {
  const sessions = joinPath(home, `.codex-${account}`, 'sessions')
  for (const file of (await recentRollouts($, sessions)).slice(0, 8)) {
    const offset = Math.max(0, file.size - TAIL_BYTES)
    let text: string
    try {
      text = await $.fs.read(file.path, { as: 'text', offset, length: file.size - offset })
    } catch {
      continue
    }
    const r = parseRateLimits(text)
    if (r) return { account, ...r }
  }
  return {
    account,
    primaryPct: null,
    primaryReset: null,
    weeklyPct: null,
    weeklyReset: null,
    plan: null,
    reached: null,
    updatedAt: null,
  }
}

export async function readAllUsage($: FsOnly, home: string): Promise<AccountUsage[]> {
  const accounts = await findAccounts($, home)
  return Promise.all(accounts.map(a => readAccountUsage($, home, a)))
}

/**
 * The account to give work to: not at a limit, lowest weekly use, then lowest
 * 5-hour use, then fewest running jobs. Accounts with no reading come last.
 */
export function pickAccount(
  usage: readonly AccountUsage[],
  running: Readonly<Record<string, number>> = {},
): string | null {
  const nowSec = Date.now() / 1000
  const pct = (p: number | null, reset: number | null) =>
    p === null ? null : reset !== null && reset < nowSec ? 0 : p // window already reset
  const open = usage.filter(u => {
    const w = pct(u.weeklyPct, u.weeklyReset)
    const p = pct(u.primaryPct, u.primaryReset)
    const reachedStill =
      u.reached !== null && !(u.weeklyReset !== null && u.weeklyReset < nowSec)
    return !reachedStill && (w ?? 0) < 100 && (p ?? 0) < 100
  })
  const key = (u: AccountUsage) => [
    u.weeklyPct === null ? 1 : 0,
    pct(u.weeklyPct, u.weeklyReset) ?? 0,
    pct(u.primaryPct, u.primaryReset) ?? 0,
    running[u.account] ?? 0,
  ]
  open.sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return (ka[i] ?? 0) - (kb[i] ?? 0)
    return 0
  })
  return open[0]?.account ?? null
}

export function two(n: number) {
  return String(n).padStart(2, '0')
}

/** Unix seconds as local `dd/MM HH:mm`. */
export function fmtReset(sec: number | null): string {
  if (sec === null) return '-'
  const d = new Date(sec * 1000)
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`
}

export function fmtPct(p: number | null): string {
  return p === null ? '?' : `${Math.round(p)}%`
}

export function usageTable(usage: readonly AccountUsage[]): string {
  if (usage.length === 0) return 'Không thấy tài khoản Codex nào (thư mục .codex-<tên> có auth.json trong thư mục home).'
  const rows = usage.map(u =>
    u.updatedAt === null
      ? `acc${u.account}  chưa có dữ liệu`
      : `acc${u.account}  ${u.plan ?? ''}  5h ${fmtPct(u.primaryPct).padStart(4)} (reset ${fmtReset(u.primaryReset)})` +
        `  tuần ${fmtPct(u.weeklyPct).padStart(4)} (reset ${fmtReset(u.weeklyReset)})` +
        `  cập nhật ${fmtReset(u.updatedAt / 1000)}${u.reached ? `  ĐÃ CHẠM HẠN MỨC: ${u.reached}` : ''}`,
  )
  return rows.join('\n')
}
