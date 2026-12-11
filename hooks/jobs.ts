import type { EngineInterface } from 'claude-code'

import type { Job } from '../types'
import { joinPath, two } from './usage'

// Codex jobs run detached (started through WMI, so they outlive a reload of
// this mod and the session), each in its own folder under
// %USERPROFILE%\.codex-jobs\<id>, which is the record: job.json, prompt.txt,
// run.cmd, log.txt, result.md and exit.txt (the exit code, or `stopped`).

const GIT = 'C:\\Program Files\\Git\\cmd\\git.exe'
const EXTRA_PATH = 'C:\\Program Files\\Git\\cmd;C:\\Program Files\\dotnet'

export type DispatchInput = {
  prompt: string
  cwd: string
  account?: string
  worktree?: boolean
  base?: string
  model?: string
}

export async function homeDir($: EngineInterface): Promise<string> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (!home) throw new Error('USERPROFILE is not set')
  return home
}

export const jobsRoot = (home: string) => joinPath(home, '.codex-jobs')

/** PowerShell single-quoted literal. */
const q = (s: string) => `'${s.replace(/'/g, "''")}'`

async function ps($: EngineInterface, script: string, timeoutMs = 30000) {
  return $.process.run(
    ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeoutMs },
  )
}

function newId(): string {
  const d = new Date()
  const rand = crypto.randomUUID().slice(0, 4)
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-${rand}`
}

async function codexExe($: EngineInterface): Promise<string> {
  const local = await $.env.get('LOCALAPPDATA')
  if (local) {
    const p = joinPath(local, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')
    if (await $.fs.exists(p).catch(() => false)) return p
  }
  const ran = await $.process.run(['where.exe', 'codex'], { timeoutMs: 10000 }).catch(() => null)
  const first = ran?.exitCode === 0 ? ran.stdout.split(/\r?\n/).find(l => /\.(exe|cmd)$/i.test(l.trim())) : undefined
  if (!first) throw new Error('codex.exe not found (looked in %LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin and PATH)')
  return first.trim()
}

/** Makes a git worktree for the job when `cwd` is in a git repository. */
async function makeWorktree($: EngineInterface, cwd: string, id: string, base: string) {
  const top = await $.process.run([GIT, '-C', cwd, 'rev-parse', '--show-toplevel', '--show-prefix'], {
    timeoutMs: 15000,
  })
  if (top.exitCode !== 0) return null // not a repository: run in cwd itself
  const [rootLine = '', prefix = ''] = top.stdout.split(/\r?\n/)
  const repo = rootLine.trim().replace(/\//g, '\\')
  const cut = repo.lastIndexOf('\\')
  const path = joinPath(repo.slice(0, cut), `${repo.slice(cut + 1)}-codex`, id)
  const branch = `codex/${id}`
  const add = await $.process.run([GIT, '-C', repo, 'worktree', 'add', '-b', branch, path, base], {
    timeoutMs: 120000,
  })
  if (add.exitCode !== 0) throw new Error(`git worktree add failed: ${(add.stderr || add.stdout).trim()}`)
  const sub = prefix.trim().replace(/\//g, '\\').replace(/\\$/, '')
  return { repo, path, branch, workdir: sub ? joinPath(path, sub) : path }
}

function runCmd(o: { codex: string; account: string; home: string; workdir: string; dir: string; model?: string }) {
  const model = o.model ? ` -m ${o.model}` : ''
  return [
    '@echo off',
    'chcp 65001 >nul',
    `set "CODEX_HOME=${joinPath(o.home, `.codex-${o.account}`)}"`,
    `set "PATH=${EXTRA_PATH};%PATH%"`,
    `cd /d "${o.workdir}"`,
    // Windows: workspace-write needs the unelevated sandbox, or Codex drops to read-only.
    `"${o.codex}" exec -C "${o.workdir}"${model} -s workspace-write -c approval_policy=never` +
      ` -c windows.sandbox=unelevated -c sandbox_workspace_write.network_access=true --skip-git-repo-check` +
      ` -o "${o.dir}\\result.md" - < "${o.dir}\\prompt.txt" > "${o.dir}\\log.txt" 2>&1`,
    `>"${o.dir}\\exit.txt" echo %ERRORLEVEL%`,
    '',
  ].join('\r\n')
}

const BAD_PATH = /["%\r\n]/

export async function dispatch($: EngineInterface, input: DispatchInput, account: string): Promise<Job> {
  const prompt = input.prompt?.trim()
  if (!prompt) throw new Error('prompt is empty')
  if (!input.cwd || BAD_PATH.test(input.cwd)) throw new Error('cwd is missing or holds " or %')
  if (input.model && !/^[\w.\-]+$/.test(input.model)) throw new Error('model name is not valid')
  if (input.base && !/^[\w./\-]+$/.test(input.base)) throw new Error('base is not a valid ref')
  const stat = await $.fs.stat(input.cwd).catch(() => null)
  if (stat?.kind !== 'dir') throw new Error(`cwd is not a folder: ${input.cwd}`)

  const home = await homeDir($)
  const id = newId()
  const dir = joinPath(jobsRoot(home), id)
  const codex = await codexExe($)

  const wt = input.worktree === false ? null : await makeWorktree($, input.cwd, id, input.base ?? 'HEAD')
  const workdir = wt?.workdir ?? input.cwd
  if (BAD_PATH.test(workdir)) throw new Error('worktree path holds " or %')

  const made = await ps($, `New-Item -ItemType Directory -Force -Path ${q(dir)} | Out-Null`)
  if (made.exitCode !== 0) throw new Error(`could not make ${dir}: ${made.stderr.trim()}`)
  await $.fs.write(joinPath(dir, 'prompt.txt'), prompt)
  await $.fs.write(joinPath(dir, 'run.cmd'), runCmd({ codex, account, home, workdir, dir, model: input.model }))

  const job: Job = {
    id,
    account,
    cwd: input.cwd,
    workdir,
    worktree: wt ? { repo: wt.repo, path: wt.path, branch: wt.branch } : null,
    dir,
    prompt: prompt.length > 300 ? `${prompt.slice(0, 300)}…` : prompt,
    pid: null,
    startedAt: Date.now(),
    endedAt: null,
    status: 'running',
    exitCode: null,
  }
  await saveJob($, job)

  // WMI starts the child outside this process tree, so it survives a reload.
  const launch = await ps(
    $,
    [
      `$si = ([wmiclass]'Win32_ProcessStartup').CreateInstance(); $si.ShowWindow = 0`,
      `$r = ([wmiclass]'Win32_Process').Create(${q(`cmd.exe /d /c "${dir}\\run.cmd"`)}, ${q(workdir)}, $si)`,
      `"$($r.ReturnValue) $($r.ProcessId)"`,
    ].join('; '),
  )
  const [rv, pid] = launch.stdout.trim().split(/\s+/).map(Number)
  if (launch.exitCode !== 0 || rv !== 0 || !pid) {
    const failed = { ...job, status: 'failed' as const, endedAt: Date.now() }
    await saveJob($, failed)
    throw new Error(`could not start Codex (WMI ${rv}): ${launch.stderr.trim()}`)
  }
  const started = { ...job, pid }
  await saveJob($, started)
  return started
}

export async function saveJob($: EngineInterface, job: Job) {
  await $.fs.write(joinPath(job.dir, 'job.json'), JSON.stringify(job, null, 2))
}

/** Jobs recorded on disk, newest first. */
export async function loadJobs($: EngineInterface, limit = 40): Promise<Job[]> {
  const root = jobsRoot(await homeDir($))
  const entries = await $.fs.list(root).catch(() => [])
  const names = entries.filter(e => e.kind === 'dir').map(e => e.name).sort().reverse().slice(0, limit)
  const jobs: Job[] = []
  for (const n of names) {
    try {
      jobs.push(JSON.parse(await $.fs.read(joinPath(root, n, 'job.json'))) as Job)
    } catch {
      // a folder without a readable record
    }
  }
  return jobs
}

async function alivePids($: EngineInterface, pids: number[]): Promise<Set<number>> {
  if (pids.length === 0) return new Set()
  const ran = await ps(
    $,
    `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Where-Object ProcessName -eq 'cmd' | ForEach-Object Id`,
  )
  return new Set(ran.stdout.split(/\s+/).filter(Boolean).map(Number))
}

async function readExit($: EngineInterface, job: Job): Promise<string | null> {
  try {
    return (await $.fs.read(joinPath(job.dir, 'exit.txt'))).trim()
  } catch {
    return null
  }
}

/** Settles the status of running jobs. Answers the jobs whose status changed. */
export async function refreshJobs($: EngineInterface, jobs: Job[]): Promise<{ jobs: Job[]; changed: Job[] }> {
  const running = jobs.filter(j => j.status === 'running')
  if (running.length === 0) return { jobs, changed: [] }
  const alive = await alivePids($, running.map(j => j.pid).filter((p): p is number => p !== null))
  const changed: Job[] = []
  const next = await Promise.all(
    jobs.map(async j => {
      if (j.status !== 'running') return j
      const exit = await readExit($, j)
      let settled: Job | null = null
      if (exit === 'stopped') settled = { ...j, status: 'stopped', endedAt: Date.now() }
      else if (exit !== null && /^-?\d+$/.test(exit)) {
        const code = Number(exit)
        settled = { ...j, status: code === 0 ? 'done' : 'failed', exitCode: code, endedAt: Date.now() }
      } else if (j.pid !== null && !alive.has(j.pid)) {
        // Gone without writing exit.txt: give a write in flight one more look.
        const again = await readExit($, j)
        if (again === null) settled = { ...j, status: 'lost', endedAt: Date.now() }
      }
      if (!settled) return j
      await saveJob($, settled)
      changed.push(settled)
      return settled
    }),
  )
  return { jobs: next, changed }
}

/** Kills the job's process tree and any codex.exe still writing to its folder. */
export async function stopJob($: EngineInterface, job: Job): Promise<{ job: Job; left: number }> {
  const kill = job.pid ? `taskkill /T /F /PID ${job.pid} 2>$null | Out-Null; ` : ''
  const dirLike = q(`*${job.dir}*`)
  const ran = await ps(
    $,
    kill +
      `Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object { $_.CommandLine -like ${dirLike} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ` +
      `Start-Sleep -Milliseconds 500; ` +
      `@(Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object { $_.CommandLine -like ${dirLike} }).Count`,
  )
  const left = Number(ran.stdout.trim().split(/\s+/).pop() ?? '0') || 0
  if ((await readExit($, job)) === null) await $.fs.write(joinPath(job.dir, 'exit.txt'), 'stopped')
  const stopped: Job = job.status === 'running' ? { ...job, status: 'stopped', endedAt: Date.now() } : job
  await saveJob($, stopped)
  return { job: stopped, left }
}

export async function readTail($: EngineInterface, path: string, lines: number): Promise<string | null> {
  const stat = await $.fs.stat(path).catch(() => null)
  if (!stat || stat.kind !== 'file') return null
  const length = Math.min(stat.size, 64 * 1024)
  const text = await $.fs.read(path, { as: 'text', offset: stat.size - length, length })
  return text.split(/\r?\n/).slice(-lines).join('\n')
}

export async function jobResult($: EngineInterface, job: Job, logLines = 40) {
  const result = await $.fs.read(joinPath(job.dir, 'result.md')).catch(() => null)
  const log = await readTail($, joinPath(job.dir, 'log.txt'), logLines)
  return { job, result, logTail: log }
}

export function fmtJob(j: Job): string {
  const d = new Date(j.startedAt)
  const at = `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}`
  const code = j.exitCode !== null ? ` (exit ${j.exitCode})` : ''
  return `${j.id}  acc${j.account}  ${j.status}${code}  ${at}  ${j.workdir}`
}
