import { expect, test } from 'claude-code/testing'

import { agyLines, agyTable, agyTop, parseAgyUsage, readAgyUsage, type AgyEngine } from '../hooks/agy'

// The real `agy usage --json` layout is not documented, so these samples are
// guesses at likely shapes. A sample taken from a signed-in agy should be added
// here once one is seen.

const NOW = Date.parse('2026-12-11T12:00:00Z')

test('rows with group, window, remaining percent and an ISO reset are read', async () => {
  const out = JSON.stringify({
    limits: [
      { group: 'Gemini', window: '5h', remainingPercent: 80, resetTime: '2026-12-11T15:00:00Z' },
      { group: 'Gemini', window: 'weekly', remainingPercent: 63, resetTime: '2026-12-15T00:00:00Z' },
      { group: 'Claude and GPT', window: 'weekly', remaining: '5%', resetTime: '2026-12-15T00:00:00Z' },
    ],
  })
  const rows = parseAgyUsage(out, NOW)
  expect(rows.map(r => [r.group, r.window, Math.round(r.usedPct ?? -1)])).toEqual([
    ['Gemini', '5h', 20],
    ['Gemini', 'tuần', 37],
    ['Claude and GPT', 'tuần', 95],
  ])
  expect(rows[0]?.resetAt).toBe(Date.parse('2026-12-11T15:00:00Z') / 1000)
  expect(agyTop({ limits: rows, updatedAt: NOW })?.group).toBe('Claude and GPT')
})

test('groups as keys, windows as keys, fractions and relative resets are read', async () => {
  const out = JSON.stringify({
    gemini: { fiveHour: { remainingFraction: 0.5, resetInSeconds: 3600 }, weekly: { used_percent: 12, resets_at: 1797320146 } },
  })
  const rows = parseAgyUsage(out, NOW)
  expect(rows.map(r => [r.group, r.window, r.usedPct])).toEqual([
    ['gemini', '5h', 50],
    ['gemini', 'tuần', 12],
  ])
  expect(rows[0]?.resetAt).toBe(NOW / 1000 + 3600)
  expect(rows[1]?.resetAt).toBe(1797320146)
})

test('a small reset number is seconds left, not a time in 1970', async () => {
  const rows = parseAgyUsage('{"group":"Gemini","window":"5h","usedPercent":5,"reset":3600}', NOW)
  expect(rows[0]?.resetAt).toBe(NOW / 1000 + 3600)
  expect(parseAgyUsage('{"group":"Gemini","window":"5h","usedPercent":5,"reset":"1797320146"}', NOW)[0]?.resetAt).toBe(1797320146)
})

test('counts are turned into percents, and rows named for their window keep their group', async () => {
  const out = JSON.stringify([
    { model_group: 'Gemini Pro', limits: [{ name: 'weekly', remaining: 30, limit: 120, reset_at: 1797320146000 }] },
  ])
  const rows = parseAgyUsage(out, NOW)
  expect(rows).toEqual([{ group: 'Gemini Pro', window: 'tuần', usedPct: 75, left: '30/120', resetAt: 1797320146 }])
})

test('stream-json lines and log lines mixed in are handled; nothing readable is empty', async () => {
  const out = ['starting…', '{"type":"quota","group":"Gemini","window":"5h","usedPercent":40}', ''].join('\n')
  expect(parseAgyUsage(out, NOW).map(r => r.usedPct)).toEqual([40])
  expect(parseAgyUsage('', NOW)).toEqual([])
  expect(parseAgyUsage('not signed in', NOW)).toEqual([])
  expect(parseAgyUsage('{"error":"Please sign in"}', NOW)).toEqual([])
})

test('a count with no total is kept, shown as what is left', async () => {
  const rows = parseAgyUsage('{"group":"Claude and GPT","window":"5h","remaining":12}', NOW)
  expect(rows).toEqual([{ group: 'Claude and GPT', window: '5h', usedPct: null, left: '12', resetAt: null }])
  expect(agyLines({ limits: rows, updatedAt: NOW })[0]?.text).toBe('Claude and GPT: 5h còn 12')
})

test('lines group each model group\'s windows', async () => {
  const u = {
    limits: [
      { group: 'Gemini', window: '5h', usedPct: 20, left: null, resetAt: null },
      { group: 'Gemini', window: 'tuần', usedPct: 37, left: null, resetAt: null },
    ],
    updatedAt: NOW,
  }
  expect(agyLines(u)).toEqual([{ group: 'Gemini', text: 'Gemini: 5h 20% · tuần 37%', usedPct: 37 }])
  expect(agyTable(u)).toContain('  Gemini: 5h 20% · tuần 37%')
  expect(agyTable({ limits: [], updatedAt: null })).toBe('')
})

const engine = (o: { local?: boolean; which?: string; run?: { exitCode: number; stdout: string } }) => {
  const calls: string[][] = []
  const $ = {
    fs: { exists: async (p: string) => o.local === true && p === '/root/.local/bin/agy' },
    env: { get: async () => undefined },
    process: {
      run: async (argv: string[]) => {
        calls.push(argv)
        if (argv[0] === 'sh') return o.which ? { exitCode: 0, stdout: `${o.which}\n`, stderr: '' } : { exitCode: 1, stdout: '', stderr: '' }
        return { ...(o.run ?? { exitCode: 1, stdout: '' }), stderr: '' }
      },
    },
  } as unknown as AgyEngine
  return { $, calls }
}

test('agy is run read-only from ~/.local/bin, and a missing or signed-out agy gives nothing', async () => {
  const ok = engine({ local: true, run: { exitCode: 0, stdout: '{"group":"Gemini","window":"weekly","usedPercent":10}' } })
  const got = await readAgyUsage(ok.$, '/root', NOW)
  expect(got?.limits.map(r => r.usedPct)).toEqual([10])
  expect(got?.updatedAt).toBe(NOW)
  expect(ok.calls).toEqual([['/root/.local/bin/agy', 'usage', '--json']])

  expect(await readAgyUsage(engine({}).$, '/root', NOW)).toBe(null) // no agy
  const out = engine({ which: '/usr/bin/agy', run: { exitCode: 1, stdout: '' } }) // not signed in
  expect(await readAgyUsage(out.$, '/root', NOW)).toBe(null)
  expect(out.calls[1]).toEqual(['/usr/bin/agy', 'usage', '--json'])
})
