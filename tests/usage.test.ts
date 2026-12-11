import { expect, test } from 'claude-code/testing'

import { parseRateLimits, pickAccount, readAllUsage, usageTable, type FsOnly } from '../hooks/usage'
import type { AccountUsage } from '../types'

const limits = (p: number, w: number, extra = '') =>
  `"rate_limits":{"limit_id":"codex","primary":{"used_percent":${p},"window_minutes":300,"resets_at":1797004304},` +
  `"secondary":{"used_percent":${w},"window_minutes":10080,"resets_at":1797320146},"plan_type":"team","rate_limit_reached_type":null${extra}}`

const row = (ts: string, body: string) =>
  `{"timestamp":"${ts}","type":"event_msg","payload":{"type":"token_count","info":null,${body}}}`

const SAMPLE = [
  `{"timestamp":"2026-12-11T12:00:00.000Z","type":"session_meta","payload":{}}`,
  row('2026-12-11T12:10:00.000Z', limits(4, 36)),
  row('2026-12-11T12:15:00.000Z', '"rate_limits":null'),
  row('2026-12-11T12:20:28.796Z', limits(6, 37)),
  `{"timestamp":"2026-12-11T12:21:00.000Z","type":"response_item","payload":{"text":"ok"}}`,
  '',
].join('\n')

test('the last rate_limits line of a rollout wins', async () => {
  const r = parseRateLimits(SAMPLE)
  expect(r?.primaryPct).toBe(6)
  expect(r?.weeklyPct).toBe(37)
  expect(r?.primaryReset).toBe(1797004304)
  expect(r?.weeklyReset).toBe(1797320146)
  expect(r?.plan).toBe('team')
  expect(r?.reached).toBe(null)
  expect(r?.updatedAt).toBe(Date.parse('2026-12-11T12:20:28.796Z'))
})

test('a line cut by a tail read is skipped, and no reading is null', async () => {
  const cut = SAMPLE + row('2026-12-11T12:30:00.000Z', limits(9, 40)).slice(0, 120)
  expect(parseRateLimits(cut)?.weeklyPct).toBe(37)
  expect(parseRateLimits('{"type":"session_meta"}\n')).toBe(null)
  expect(parseRateLimits(row('x', '"rate_limits":null'))).toBe(null)
})

test('a reached limit is read', async () => {
  const text = row('2026-12-11T12:20:00.000Z', limits(100, 50).replace('"rate_limit_reached_type":null', '"rate_limit_reached_type":"primary"'))
  expect(parseRateLimits(text)?.reached).toBe('primary')
})

const usage = (account: string, p: number | null, w: number | null, reached: string | null = null): AccountUsage => ({
  account,
  primaryPct: p,
  primaryReset: p === null ? null : 4102444800, // 2100: not yet reset
  weeklyPct: w,
  weeklyReset: w === null ? null : 4102444800,
  plan: 'team',
  reached,
  updatedAt: w === null ? null : 1,
})

test('the account picked has the lowest weekly use and is not at a limit', async () => {
  expect(pickAccount([usage('1', 5, 40), usage('2', 50, 20), usage('3', 1, 60)])).toBe('2')
  expect(pickAccount([usage('1', 5, 40), usage('2', 100, 20)])).toBe('1')
  expect(pickAccount([usage('1', 5, 10, 'secondary'), usage('2', 5, 30)])).toBe('2')
  expect(pickAccount([usage('1', null, null), usage('2', 5, 95)])).toBe('2')
  expect(pickAccount([usage('1', 5, 20), usage('2', 5, 20)], { '1': 2 })).toBe('2')
  expect(pickAccount([usage('1', 100, 100)])).toBe(null)
})

test('accounts are found and read through the file system', async () => {
  // A test's `$` has no fs, so the readers get a stand-in for `$.fs`.
  const HOME = 'C:\\Users\\me'
  const day = `${HOME}\\.codex-2\\sessions\\2026\\12\\11`
  const dir = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })
  const file = (name: string, mtimeMs: number, size: number) => ({ name, kind: 'file' as const, size, mtimeMs, isLink: false })
  const older = row('2026-12-11T10:00:00.000Z', limits(1, 2))
  const tree: Record<string, ReturnType<typeof dir | typeof file>[]> = {
    [HOME]: [dir('.codex'), dir('.codex-2'), dir('.codex-10'), dir('.codex-3'), dir('Documents')],
    [`${HOME}\\.codex-2\\sessions`]: [dir('2026')],
    [`${HOME}\\.codex-2\\sessions\\2026`]: [dir('12')],
    [`${HOME}\\.codex-2\\sessions\\2026\\12`]: [dir('10'), dir('11')],
    [day]: [file('rollout-a.jsonl', 100, older.length), file('rollout-b.jsonl', 200, SAMPLE.length), file('notes.txt', 300, 1)],
  }
  const files: Record<string, string> = { [`${day}\\rollout-a.jsonl`]: older, [`${day}\\rollout-b.jsonl`]: SAMPLE }
  const reads: string[] = []
  const fs = {
    list: async (path?: string) => tree[path ?? ''] ?? [],
    exists: async (path: string) => /\\\.codex-(2|3)\\auth\.json$/.test(path),
    read: async (path: string, o?: { offset?: number; length?: number }) => {
      reads.push(path)
      const text = files[path]
      if (text === undefined) throw new Error('ENOENT')
      return text.slice(o?.offset ?? 0, (o?.offset ?? 0) + (o?.length ?? text.length))
    },
  } as unknown as FsOnly['fs']

  const all = await readAllUsage({ fs }, HOME)
  expect(all.map(u => u.account)).toEqual(['2', '3']) // .codex-10 has no auth.json
  expect(all[0]?.weeklyPct).toBe(37) // the newest file, its last line
  expect(reads).toEqual([`${day}\\rollout-b.jsonl`])
  expect(all[1]?.updatedAt).toBe(null)
  expect(usageTable(all)).toContain('acc3  chưa có dữ liệu')
})

test('a Linux home (a cloud session) is read with / paths', async () => {
  const day = '/root/.codex-1/sessions/2026/12/11'
  const dir = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })
  const tree: Record<string, ReturnType<typeof dir>[] | { name: string; kind: 'file'; size: number; mtimeMs: number; isLink: boolean }[]> = {
    '/root': [dir('.codex-1')],
    '/root/.codex-1/sessions': [dir('2026')],
    '/root/.codex-1/sessions/2026': [dir('12')],
    '/root/.codex-1/sessions/2026/12': [dir('11')],
    [day]: [{ name: 'rollout-a.jsonl', kind: 'file', size: SAMPLE.length, mtimeMs: 1, isLink: false }],
  }
  const fs = {
    list: async (path?: string) => tree[path ?? ''] ?? [],
    exists: async (path: string) => path === '/root/.codex-1/auth.json',
    read: async (path: string) => {
      if (path !== `${day}/rollout-a.jsonl`) throw new Error(`ENOENT ${path}`)
      return SAMPLE
    },
  } as unknown as FsOnly['fs']
  const all = await readAllUsage({ fs }, '/root')
  expect(all.map(u => [u.account, u.weeklyPct])).toEqual([['1', 37]])
})
