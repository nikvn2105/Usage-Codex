import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AccountUsage, Job } from '../types'
import { NO_AGY, agyLines, agyTable, agyTop, readAgyUsage } from './agy'
import {
  dispatch,
  fmtJob,
  homeDir,
  jobResult,
  loadJobs,
  refreshJobs,
  stopJob,
  type DispatchInput,
} from './jobs'
import { fmtPct, fmtReset, pickAccount, readAllUsage, usageTable } from './usage'

const PANE = 'codex'
const WARN_PCT = 90
const EVERY_MS = 60_000
// `agy usage` asks Google's server each time, so it runs less often than the file reads.
const AGY_EVERY_MS = 5 * 60_000
const AGY_KEY = '@agy' // the band's expanded key for agy (account names come from folder names)

const usageAtom = atom({ plugin: 'codex-usage', key: 'usage' } as const, [], { shape: 'usage-1' })
const jobsAtom = atom({ plugin: 'codex-usage', key: 'jobs' } as const, [], { shape: 'jobs-1' })
const warnedAtom = atom({ plugin: 'codex-usage', key: 'warned' } as const, [])
const expandedAtom = atom({ plugin: 'codex-usage', key: 'expanded' } as const, '')
const agyAtom = atom({ plugin: 'codex-usage', key: 'agy' } as const, NO_AGY, { shape: 'agy-1' })


// ---------------------------------------------------------------- refreshing

async function refreshUsage($: EngineInterface): Promise<AccountUsage[]> {
  const usage = await readAllUsage($, await homeDir($))
  await update($, usageAtom, () => usage)
  await showStatus($)
  await warn($, usage)
  return usage
}

async function showStatus($: EngineInterface) {
  const usage = await read($, usageAtom)
  const top = agyTop(await read($, agyAtom))
  const parts = [
    usage.length ? `Codex ${usage.map(u => fmtPct(u.weeklyPct)).join(' · ')}` : '',
    top ? `agy ${fmtPct(top.usedPct)}` : '',
  ].filter(Boolean)
  $.ui.status(parts.length ? parts.join(' | ') : undefined)
}

let agyTriedAt = 0

/** Reads agy's quotas, at most every AGY_EVERY_MS unless forced. Missing or signed-out agy shows nothing. */
async function refreshAgy($: EngineInterface, force = false) {
  const now = Date.now()
  if (!force && now - agyTriedAt < AGY_EVERY_MS) return await read($, agyAtom)
  agyTriedAt = now
  const fresh = await readAgyUsage($, await homeDir($), now).catch(() => null)
  // A failed read keeps the last reading (its time shows how old it is).
  if (fresh) await update($, agyAtom, () => fresh)
  await showStatus($)
  return fresh ?? (await read($, agyAtom))
}

async function warn($: EngineInterface, usage: AccountUsage[]) {
  const shown = new Set(await read($, warnedAtom))
  const fresh: string[] = []
  for (const u of usage) {
    if (u.updatedAt === null) continue
    if ((u.weeklyPct ?? 0) >= WARN_PCT) {
      const key = `${u.account}:week:${u.weeklyReset}`
      if (!shown.has(key)) {
        fresh.push(key)
        $.ui.toast(`Codex acc${u.account} đã dùng ${fmtPct(u.weeklyPct)} hạn mức tuần (reset ${fmtReset(u.weeklyReset)})`, {
          key: `codex-${key}`,
        })
      }
    }
    if (u.reached) {
      const key = `${u.account}:reached:${u.reached}:${u.weeklyReset}:${u.primaryReset}`
      if (!shown.has(key)) {
        fresh.push(key)
        $.ui.toast(`Codex acc${u.account} đã chạm hạn mức (${u.reached})`, { key: `codex-${key}` })
      }
    }
  }
  if (fresh.length) await update($, warnedAtom, list => [...list, ...fresh].slice(-100))
}

async function refreshJobsState($: EngineInterface): Promise<Job[]> {
  const fromDisk = await loadJobs($)
  const { jobs, changed } = await refreshJobs($, fromDisk)
  await update($, jobsAtom, () => jobs)
  for (const j of changed) $.ui.toast(`Codex ${j.id} (acc${j.account}): ${j.status}`, { key: `codex-job-${j.id}` })
  if (changed.length) await refreshUsage($) // a finished run leaves new numbers
  return jobs
}

/** `force` (a Làm mới press) waits for agy; otherwise agy is read in the background, so a slow agy never holds up the rest. */
async function refreshAll($: EngineInterface, force = false) {
  await refreshUsage($)
  if (force) await refreshAgy($, true)
  else void refreshAgy($).catch(() => undefined)
  await refreshJobsState($)
}

async function findJob($: EngineInterface, id: unknown): Promise<Job> {
  if (typeof id !== 'string' || !id) throw new Error('jobId is required')
  const jobs = await refreshJobsState($)
  const job = jobs.find(j => j.id === id)
  if (!job) throw new Error(`no job ${id}`)
  return job
}

// ---------------------------------------------------------------- answers

// An MCP-style tool's result is text: the summary, then the data as JSON.
const text = (data: unknown, body: string) => ({ result: `${body}\n\n${JSON.stringify(data)}` })
const fail = (err: unknown) => ({
  isError: true as const,
  result: `Error: ${String((err as Error)?.message ?? err)}`,
})

function bar(pct: number | null, width = 10): string {
  if (pct === null) return '·'.repeat(width)
  const n = Math.max(0, Math.min(width, Math.round((pct / 100) * width)))
  return '█'.repeat(n) + '░'.repeat(width - n)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'codex-usage',
      description: 'Hạn mức 5 giờ và hạn mức tuần của các tài khoản Codex',
    })
    await $.command.register({ name: 'codex', description: 'Mở pane Codex: hạn mức và việc đang chạy' })

    await $.tool.register({
      name: 'codex_usage',
      title: 'Codex usage',
      description:
        'Rate limits of each local Codex CLI account (%USERPROFILE%\\.codex-<n>), read from the last run of each: 5-hour and weekly used percent and reset times (unix seconds). Codex is not queried, so the numbers are as of updatedAt. Also gives the Antigravity CLI (agy) quotas from `agy usage --json` when agy is installed and signed in: used percent per model group and window, reset in unix seconds. The JSON is { codex: [...], agy: { limits, updatedAt } }.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      isReadOnly: true,
      isDeferred: false,
    })
    await $.tool.register({
      name: 'codex_dispatch',
      title: 'Codex dispatch',
      description:
        'Start a background Codex CLI job (codex exec, workspace-write sandbox, network on, no approvals) and return its jobId at once. If cwd is inside a git repository a new worktree is made beside the repo (<repo>-codex/<jobId>, branch codex/<jobId>) unless worktree is false. Without account, the account with the lowest weekly use that is not at a limit is picked. Poll with codex_jobs / codex_result; stop with codex_stop. Note: inside the Codex sandbox File.Replace is blocked, so some save/restore tests fail there falsely; re-run tests outside.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The full instructions for Codex.' },
          cwd: { type: 'string', description: 'Absolute Windows path of the folder or repository to work in.' },
          account: { type: 'string', description: 'Account name, e.g. "2" for .codex-2. Omit to pick automatically.' },
          worktree: { type: 'boolean', description: 'Make a git worktree when cwd is a repository. Default true.' },
          base: { type: 'string', description: 'Ref the new worktree branch starts from. Default HEAD.' },
          model: { type: 'string', description: 'Optional Codex model name.' },
        },
        required: ['prompt', 'cwd'],
        additionalProperties: false,
      },
      runsCode: true,
      isDeferred: false,
    })
    await $.tool.register({
      name: 'codex_jobs',
      title: 'Codex jobs',
      description: 'List recent Codex jobs started by codex_dispatch, newest first, with status (running, done, failed, stopped, lost).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      isReadOnly: true,
      isDeferred: false,
    })
    await $.tool.register({
      name: 'codex_result',
      title: 'Codex result',
      description: "A Codex job's status, its final message (result.md, once done) and the tail of its log.",
      inputSchema: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          logLines: { type: 'number', description: 'Log lines to include. Default 40.' },
        },
        required: ['jobId'],
        additionalProperties: false,
      },
      isReadOnly: true,
      isDeferred: false,
    })
    await $.tool.register({
      name: 'codex_stop',
      title: 'Codex stop',
      description: 'Stop a running Codex job: kills its process tree and any codex.exe still working for it.',
      inputSchema: {
        type: 'object',
        properties: { jobId: { type: 'string' } },
        required: ['jobId'],
        additionalProperties: false,
      },
      isDestructive: true,
      isDeferred: false,
    })

    await refreshAll($).catch(() => undefined)
    $.clock.every(EVERY_MS, () => {
      void refreshAll($).catch(() => undefined)
    })
    return next(e)
  })

  on('command.run', { command: 'codex-usage' }, async $ => {
    try {
      const usage = await refreshUsage($)
      const agy = await refreshAgy($, true)
      return { text: [usageTable(usage), agyTable(agy)].filter(Boolean).join('\n\n') }
    } catch (err) {
      return { text: `Không đọc được hạn mức Codex: ${String(err)}` }
    }
  })

  on('command.run', { command: 'codex' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Codex' })
    void refreshAll($).catch(() => undefined)
    return { text: 'Đã mở pane Codex.' }
  })

  // ------------------------------------------------------------- tools

  on('tool.run', { tool: 'mcp__codex-usage__codex_usage' }, async $ => {
    try {
      const usage = await refreshUsage($)
      const agy = await refreshAgy($, true)
      return text({ codex: usage, agy }, [usageTable(usage), agyTable(agy)].filter(Boolean).join('\n\n'))
    } catch (err) {
      return fail(err)
    }
  })

  on('tool.run', { tool: 'mcp__codex-usage__codex_dispatch' }, async ($, e) => {
    try {
      const input = e as unknown as DispatchInput
      const usage = await refreshUsage($)
      const jobs = await refreshJobsState($)
      let account = input.account
      if (account !== undefined) {
        if (!usage.some(u => u.account === account)) throw new Error(`no logged-in account .codex-${account}`)
      } else {
        const running: Record<string, number> = {}
        for (const j of jobs) if (j.status === 'running') running[j.account] = (running[j.account] ?? 0) + 1
        account = pickAccount(usage, running) ?? undefined
        if (!account) throw new Error('every Codex account is at a limit')
      }
      const job = await dispatch($, input, account)
      await update($, jobsAtom, list => [job, ...list.filter(j => j.id !== job.id)])
      return text(
        { jobId: job.id, account: job.account, workdir: job.workdir, worktree: job.worktree, dir: job.dir },
        `Started ${job.id} on acc${job.account} in ${job.workdir}${job.worktree ? ` (branch ${job.worktree.branch})` : ''}.`,
      )
    } catch (err) {
      return fail(err)
    }
  })

  on('tool.run', { tool: 'mcp__codex-usage__codex_jobs' }, async $ => {
    try {
      const jobs = await refreshJobsState($)
      return text(jobs, jobs.length ? jobs.map(fmtJob).join('\n') : 'No Codex jobs yet.')
    } catch (err) {
      return fail(err)
    }
  })

  on('tool.run', { tool: 'mcp__codex-usage__codex_result' }, async ($, e) => {
    try {
      const job = await findJob($, e.jobId)
      const lines = typeof e.logLines === 'number' ? Math.max(1, Math.min(400, e.logLines)) : 40
      const r = await jobResult($, job, lines)
      return text(
        r,
        `${fmtJob(job)}\n\n## result.md\n${r.result ?? '(none yet)'}\n\n## log (last ${lines} lines)\n${r.logTail ?? '(none)'}`,
      )
    } catch (err) {
      return fail(err)
    }
  })

  on('tool.run', { tool: 'mcp__codex-usage__codex_stop' }, async ($, e) => {
    try {
      const job = await findJob($, e.jobId)
      const { job: stopped, left } = await stopJob($, job)
      await update($, jobsAtom, list => list.map(j => (j.id === stopped.id ? stopped : j)))
      return text({ job: stopped, codexLeft: left }, `${fmtJob(stopped)}; codex.exe left for it: ${left}`)
    } catch (err) {
      return fail(err)
    }
  })

  // ------------------------------------------------------------- band

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const usage = await read($, usageAtom)
    const agy = await read($, agyAtom)
    const agyBest = agyTop(agy)
    if (e.props.hasSurvey || (usage.length === 0 && !agyBest)) return next(e)
    // Other mods share this slot: draw theirs below ours. next(e) rejects when nothing answers beneath.
    const below = await next(e).catch(() => undefined)
    const runningJobs = (await read($, jobsAtom)).filter(j => j.status === 'running')
    const expanded = await read($, expandedAtom)
    const open = usage.find(u => u.account === expanded)
    const { Box, Text, Button } = $.ui.resolve(e)
    const width = e.surface === 'terminal' ? e.props.bodyColumns : undefined
    const tone = (u: AccountUsage) =>
      u.reached || (u.weeklyPct ?? 0) >= WARN_PCT ? 'error' : (u.weeklyPct ?? 0) >= 75 ? 'warning' : undefined
    const agyTone = (r: { usedPct: number | null } | null) =>
      (r?.usedPct ?? 0) >= WARN_PCT ? 'error' : (r?.usedPct ?? 0) >= 75 ? 'warning' : undefined
    const agyOpen = agyBest !== null && expanded === AGY_KEY
    const toggle = (account: string) => update($, expandedAtom, cur => (cur === account ? '' : account))

    const row = (
      <Box flexDirection="row" alignItems="center" gap={2} width={width}>
        {usage.length > 0 && <Text bold>Codex</Text>}
        {usage.map(u => (
          <Button key={`acc-${u.account}`} plain onPress={() => toggle(u.account)}>
            <Text color={tone(u)}>{`${open === u ? '▾' : '▸'} acc${u.account} ${fmtPct(u.weeklyPct)}`}</Text>
          </Button>
        ))}
        {agyBest && (
          <Button key="agy" plain onPress={() => toggle(AGY_KEY)}>
            <Text color={agyTone(agyBest)}>{`${agyOpen ? '▾' : '▸'} agy ${fmtPct(agyBest.usedPct)}`}</Text>
          </Button>
        )}
        {runningJobs.length > 0 && <Text color="suggestion">{`▶ ${runningJobs.length} đang chạy`}</Text>}
        <Box flexGrow={1} />
        <Button key="pane" plain label="Pane" onPress={() => $.ui.open({ id: PANE, title: 'Codex' })} />
        <Button key="band-refresh" plain label="Làm mới" onPress={() => refreshAll($, true)} />
      </Box>
    )
    const jobsOf = open ? runningJobs.filter(j => j.account === open.account) : []
    const mine = open ? (
      <Box flexDirection="column" width={width}>
        {row}
        <Text color={tone(open)} wrap="truncate-end">
          {`acc${open.account}${open.plan ? ` (${open.plan})` : ''}: 5h ${fmtPct(open.primaryPct)}, reset ${fmtReset(open.primaryReset)} · tuần ${fmtPct(open.weeklyPct)}, reset ${fmtReset(open.weeklyReset)}${open.reached ? ` · ĐÃ CHẠM HẠN MỨC (${open.reached})` : ''}`}
        </Text>
        <Text dimColor wrap="truncate-end">
          {`cập nhật ${open.updatedAt ? fmtReset(open.updatedAt / 1000) : 'chưa có dữ liệu'} · ${jobsOf.length} việc đang chạy`}
        </Text>
        {jobsOf.slice(0, 3).map(j => (
          <Text dimColor wrap="truncate-end">{`▶ ${j.id}: ${j.prompt.split('\n')[0]}`}</Text>
        ))}
      </Box>
    ) : agyOpen ? (
      <Box flexDirection="column" width={width}>
        {row}
        {agyLines(agy).map(l => (
          <Text key={`agy-${l.group}`} color={agyTone(l)} wrap="truncate-end">{`agy ${l.text}`}</Text>
        ))}
        <Text dimColor wrap="truncate-end">{`agy: % đã dùng · đọc lúc ${agy.updatedAt ? fmtReset(agy.updatedAt / 1000) : '-'}`}</Text>
      </Box>
    ) : row
    return below ? <Box flexDirection="column">{mine}{below}</Box> : mine
  }).catch(($, e, next) => next(e))

  // ------------------------------------------------------------- pane

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const usage = await read($, usageAtom)
    const agy = await read($, agyAtom)
    const jobs = await read($, jobsAtom)
    const running = jobs.filter(j => j.status === 'running')
    const recent = jobs.filter(j => j.status !== 'running').slice(0, 8)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>Hạn mức (lần chạy cuối)</Text>
          {usage.length === 0 && <Text dimColor>Không thấy tài khoản .codex-* nào.</Text>}
          {usage.map(u => (
            <Text color={u.reached || (u.weeklyPct ?? 0) >= WARN_PCT ? 'red' : undefined}>
              {`acc${u.account}  5h ${bar(u.primaryPct, 6)} ${fmtPct(u.primaryPct).padStart(4)}  tuần ${bar(u.weeklyPct)} ${fmtPct(u.weeklyPct).padStart(4)}`}
            </Text>
          ))}
          {usage.map(u => (
            <Text dimColor>
              {`acc${u.account}  reset 5h ${fmtReset(u.primaryReset)} · tuần ${fmtReset(u.weeklyReset)}${u.updatedAt ? ` · cập nhật ${fmtReset(u.updatedAt / 1000)}` : ''}`}
            </Text>
          ))}
        </Box>
        {agy.limits.length > 0 && (
          <Box flexDirection="column">
            <Text bold>agy (% đã dùng)</Text>
            {agyLines(agy).map(l => (
              <Text color={(l.usedPct ?? 0) >= WARN_PCT ? 'red' : undefined}>{l.text}</Text>
            ))}
            <Text dimColor>{`đọc lúc ${agy.updatedAt ? fmtReset(agy.updatedAt / 1000) : '-'}`}</Text>
          </Box>
        )}
        <Box flexDirection="column">
          <Text bold>{`Đang chạy (${running.length})`}</Text>
          {running.length === 0 && <Text dimColor>Không có việc nào.</Text>}
          {running.map(j => (
            <Box flexDirection="row" gap={1}>
              <Text>{`${j.id} acc${j.account}`}</Text>
              <Button
                key={`stop-${j.id}`}
                label="Dừng"
                onPress={async () => {
                  const { job } = await stopJob($, j)
                  await update($, jobsAtom, list => list.map(x => (x.id === job.id ? job : x)))
                }}
              />
            </Box>
          ))}
          {running.map(j => (
            <Text dimColor wrap="truncate-end">{`${j.id}: ${j.prompt.split('\n')[0]}`}</Text>
          ))}
        </Box>
        <Box flexDirection="column">
          <Text bold>Gần đây</Text>
          {recent.length === 0 && <Text dimColor>Chưa có.</Text>}
          {recent.map(j => (
            <Text dimColor={j.status === 'done'} wrap="truncate-end">{`${j.status.padEnd(7)} ${j.id} acc${j.account}`}</Text>
          ))}
        </Box>
        <Button key="refresh" label="Làm mới" onPress={() => refreshAll($, true)} />
      </Box>
    )
  })
}
