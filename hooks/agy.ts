import type { EngineInterface } from 'claude-code'

import type { AgyLimit, AgyUsage } from '../types'
import { fmtPct, fmtReset, joinPath } from './usage'

// Antigravity CLI (agy) quotas, read with `agy usage --json` (agy 1.5.22+).
// It only reads: no session is started and no credential is touched. With no
// agy, or agy not signed in (or signed in with a Gemini API key, where the
// command is not offered), nothing is shown.
//
// The JSON's field names are not documented (the docs only say each row has
// a model group, the limit, what is left as a percentage or a count, and the
// reset time), so the parser looks for those by several likely names.

export type AgyEngine = Pick<EngineInterface, 'process' | 'fs' | 'env'>

export const NO_AGY: AgyUsage = { limits: [], updatedAt: null }

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '')

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The first of `names` (in their order) that `o` has with a value `ok` accepts. */
function field(o: Obj, names: readonly string[], ok: (v: unknown) => boolean = () => true): unknown {
  const keys = Object.keys(o)
  for (const name of names) {
    const k = keys.find(k => norm(k) === name)
    if (k !== undefined && ok(o[k])) return o[k]
  }
  return undefined
}

const isText = (v: unknown) => typeof v === 'string' && v.trim() !== ''
const WINDOW_WORD = /week|tuần|7\s*d|(^|\D)5\s*h|five|hour|daily|(^|\W)day/i

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*%?\s*$/.test(v)) return parseFloat(v)
  return null
}

const USED_PCT = ['usedpercent', 'usedpct', 'percentused', 'usedpercentage', 'usagepercent', 'percentageused']
const LEFT_PCT = ['remainingpercent', 'remainingpct', 'percentremaining', 'remainingpercentage', 'percentageremaining', 'leftpercent']
const LEFT_FRAC = ['remainingfraction', 'fractionremaining', 'remainingratio']
const USED_FRAC = ['usedfraction', 'fractionused', 'usedratio']
const LEFT = ['remaining', 'left', 'remainingcount', 'remainingquota', 'available']
const USED = ['used', 'usedcount', 'consumed']
const TOTAL = ['limit', 'total', 'quota', 'max', 'cap', 'limitcount']
const GROUP = ['group', 'modelgroup', 'groupname', 'model', 'models', 'family', 'name', 'displayname', 'label']
const WINDOW = ['window', 'period', 'windowname', 'limittype', 'type', 'kind', 'duration', 'interval', 'limit', 'limitname']
const WINDOW_MIN = ['windowminutes', 'periodminutes', 'durationminutes']
const RESET = ['resetat', 'resetsat', 'resettime', 'resetstime', 'reset', 'resetson', 'nextreset', 'resetdate']
const RESET_IN = ['resetin', 'resetsin', 'resetinseconds', 'resetsinseconds', 'secondsuntilreset']

/** The used percent of one row, from whichever form agy gives. */
function usedPct(o: Obj): number | null {
  const used = num(field(o, USED_PCT))
  if (used !== null) return used
  const left = num(field(o, LEFT_PCT))
  if (left !== null) return 100 - left
  const leftFrac = num(field(o, LEFT_FRAC))
  if (leftFrac !== null) return (1 - leftFrac) * 100
  const usedFrac = num(field(o, USED_FRAC))
  if (usedFrac !== null) return usedFrac * 100
  const leftRaw = field(o, LEFT)
  if (typeof leftRaw === 'string' && leftRaw.trim().endsWith('%')) return 100 - (num(leftRaw) ?? 100)
  const total = num(field(o, TOTAL))
  if (total !== null && total > 0) {
    const leftN = num(leftRaw)
    if (leftN !== null) return ((total - leftN) / total) * 100
    const usedN = num(field(o, USED))
    if (usedN !== null) return (usedN / total) * 100
  }
  return null
}

function leftText(o: Obj): string | null {
  const v = field(o, LEFT)
  if (typeof v === 'number' || typeof v === 'string') {
    const total = num(field(o, TOTAL))
    return total !== null && !String(v).includes('%') ? `${v}/${total}` : String(v)
  }
  return null
}

/** `5h`, `tuần`, or the name agy gives the window. */
function windowOf(o: Obj): string | null {
  const minutes = num(field(o, WINDOW_MIN))
  if (minutes === 300) return '5h'
  if (minutes === 10080) return 'tuần'
  const v = field(o, WINDOW, isText)
  if (typeof v !== 'string') return minutes !== null ? `${minutes}m` : null
  const s = v.toLowerCase()
  if (/week|7\s*d|tuần/.test(s)) return 'tuần'
  if (/(^|\D)5\s*h|five|5-hour|5 hour/.test(s)) return '5h'
  if (/day|24\s*h/.test(s)) return 'ngày'
  return v.trim()
}

/** Unix seconds, from seconds, milliseconds or an ISO time; or relative seconds. */
function resetOf(o: Obj, nowMs: number): number | null {
  const v = field(o, RESET)
  const n = num(v)
  if (n !== null) return n > 1e12 ? Math.round(n / 1000) : n >= 1e9 ? n : Math.round(nowMs / 1000 + n) // ms, unix s, or seconds left (before 2001 is no real reset)
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v)
    if (Number.isFinite(t)) return Math.round(t / 1000)
  }
  const inSec = num(field(o, RESET_IN))
  return inSec !== null ? Math.round(nowMs / 1000 + inSec) : null
}

function groupOf(o: Obj): string | null {
  const v = field(o, GROUP, x => isText(x) || Array.isArray(x))
  if (typeof v === 'string') return v.trim()
  if (Array.isArray(v) && v.every(x => typeof x === 'string') && v.length) return v.join(', ')
  return null
}

function walk(v: unknown, group: string | null, nowMs: number, out: AgyLimit[], depth: number) {
  if (depth > 8) return
  if (Array.isArray(v)) {
    for (const x of v) walk(x, group, nowMs, out, depth + 1)
    return
  }
  if (!isObj(v)) return
  const own = groupOf(v)
  const pct = usedPct(v)
  // A count with no total gives no percent; it is still a row when it says which window or reset.
  const countOnly = pct === null && leftText(v) !== null && (windowOf(v) !== null || resetOf(v, nowMs) !== null)
  if (pct !== null || countOnly) {
    // A row named for its window (`{"name": "weekly", ...}`) belongs to the group above it.
    const ownIsWindow = own !== null && WINDOW_WORD.test(own) && windowOf(v) === null
    out.push({
      group: (ownIsWindow ? group : own ?? group) ?? 'agy',
      window: windowOf(v) ?? (ownIsWindow ? windowOf({ window: own }) : null),
      usedPct: pct === null ? null : Math.max(0, Math.min(100, pct)),
      left: leftText(v),
      resetAt: resetOf(v, nowMs),
    })
    return
  }
  const g = own ?? group
  for (const [k, x] of Object.entries(v)) {
    if (!isObj(x) && !Array.isArray(x)) continue
    // A key holding rows names their window (`{"weekly": {...}}`) or their group (`{"gemini": [...]}`).
    const keyWindow = WINDOW_WORD.test(k) ? windowOf({ window: k }) : null
    const keyGroup = keyWindow === null && !/^\d+$/.test(k) && !CONTAINER.test(k) ? k : null
    const before = out.length
    walk(x, keyGroup ?? g, nowMs, out, depth + 1)
    if (keyWindow) for (const r of out.slice(before)) if (r.window === null) r.window = keyWindow
  }
}

const CONTAINER = /^(limits?|quotas?|rows|data|items|results?|usage|groups|models|buckets|entries|windows)$/i

/** The quota rows in `agy usage --json` output (one JSON value, or one per line). */
export function parseAgyUsage(stdout: string, nowMs = Date.now()): AgyLimit[] {
  const values: unknown[] = []
  const whole = stdout.trim()
  if (!whole) return []
  try {
    values.push(JSON.parse(whole))
  } catch {
    for (const line of whole.split(/\r?\n/)) {
      const t = line.trim()
      if (!t.startsWith('{') && !t.startsWith('[')) continue
      try {
        values.push(JSON.parse(t))
      } catch {
        // not JSON: a log line
      }
    }
  }
  const out: AgyLimit[] = []
  for (const v of values) walk(v, null, nowMs, out, 0)
  const seen = new Set<string>()
  return out.filter(r => {
    const key = `${r.group}|${r.window}|${r.usedPct}|${r.resetAt}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The command that runs agy, or null when there is none. */
async function agyCommand($: AgyEngine, home: string): Promise<string[] | null> {
  if (home.startsWith('/')) {
    const local = joinPath(home, '.local', 'bin', 'agy')
    if (await $.fs.exists(local).catch(() => false)) return [local]
    // `command -v` is in every POSIX sh; `which` is missing from some slim images.
    const found = await $.process.run(['sh', '-c', 'command -v agy'], { timeoutMs: 5000 }).catch(() => null)
    const path = found?.exitCode === 0 ? found.stdout.trim().split('\n')[0] : undefined
    return path ? [path] : null
  }
  const where = await $.process.run(['where.exe', 'agy'], { timeoutMs: 5000 }).catch(() => null)
  if (where?.exitCode !== 0) return null
  const paths = where.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const exe = paths.find(p => /\.exe$/i.test(p))
  if (exe) return [exe]
  const cmd = paths.find(p => /\.(cmd|bat)$/i.test(p))
  return cmd ? ['cmd.exe', '/d', '/c', cmd] : null
}

/** agy's quotas now, or null when agy is missing, not signed in, or gave nothing readable. */
export async function readAgyUsage($: AgyEngine, home: string, nowMs = Date.now()): Promise<AgyUsage | null> {
  const cmd = await agyCommand($, home)
  if (!cmd) return null
  const ran = await $.process.run([...cmd, 'usage', '--json'], { timeoutMs: 30000 }).catch(() => null)
  if (!ran || ran.exitCode !== 0) return null
  const limits = parseAgyUsage(ran.stdout, nowMs)
  return limits.length ? { limits, updatedAt: nowMs } : null
}

/** The row closest to its limit: what the band shows. */
export function agyTop(u: AgyUsage): AgyLimit | null {
  let top: AgyLimit | null = null
  for (const r of u.limits) if (r.usedPct !== null && (top === null || r.usedPct > (top.usedPct ?? -1))) top = r
  return top
}

/**
 * One line per model group, `Gemini: 5h 20%, reset 11/12 18:00 · tuần 37%, reset 15/12 07:00`,
 * with the group's highest use (for its colour).
 */
export function agyLines(u: AgyUsage): { group: string; text: string; usedPct: number | null }[] {
  const groups = new Map<string, AgyLimit[]>()
  for (const r of u.limits) groups.set(r.group, [...(groups.get(r.group) ?? []), r])
  return [...groups].map(([group, rows]) => ({
    group,
    text:
      `${group}: ` +
      rows
        .map(r => `${r.window ?? 'hạn mức'} ${r.usedPct === null && r.left ? `còn ${r.left}` : fmtPct(r.usedPct)}${r.resetAt !== null ? `, reset ${fmtReset(r.resetAt)}` : ''}`)
        .join(' · '),
    usedPct: agyTop({ limits: rows, updatedAt: null })?.usedPct ?? null,
  }))
}

export function agyTable(u: AgyUsage): string {
  if (!u.limits.length) return ''
  return [
    `agy (Antigravity CLI, % đã dùng; đọc lúc ${u.updatedAt ? fmtReset(u.updatedAt / 1000) : '-'})`,
    ...agyLines(u).map(l => `  ${l.text}`),
  ].join('\n')
}
