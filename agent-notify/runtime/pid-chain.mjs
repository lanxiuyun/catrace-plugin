import { execFile } from 'node:child_process'

const PID_CHAIN_MAX_DEPTH = 20
const PID_CHAIN_MAX_CACHED = 500
const PID_CHAIN_FAIL_TTL_MS = 30_000
const PID_CHAIN_SNAPSHOT_TIMEOUT_MS = 3_000

function execFileText(file, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
      resolve(err ? '' : String(stdout))
    })
  })
}

export async function processParentMap() {
  const parents = new Map()
  let out
  if (process.platform === 'win32') {
    out = await execFileText(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "{0} {1}" -f $_.ProcessId, $_.ParentProcessId }',
      ],
      PID_CHAIN_SNAPSHOT_TIMEOUT_MS,
    )
  } else {
    out = await execFileText('ps', ['-axo', 'pid=,ppid='], 4_000)
  }
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (m) parents.set(Number(m[1]), Number(m[2]))
  }
  return parents
}

export async function capturePidChain(hookPpid) {
  if (!hookPpid || hookPpid <= 1) return []
  const parents = await processParentMap()
  const chain = []
  let pid = hookPpid
  while (pid > 1 && !chain.includes(pid) && chain.length < PID_CHAIN_MAX_DEPTH) {
    chain.push(pid)
    pid = parents.get(pid) || 0
  }
  return chain
}

/**
 * Parse the JSON process snapshot produced by `opencodeSnapshotScript()`.
 * Returns rows of { p: pid, q: parentPid, n: name, c: commandLine }.
 */
export function parseOpencodeSnapshot(text) {
  const raw = String(text || '').trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((row) => row && Number.isFinite(Number(row.p)) && Number(row.p) > 1)
      .map((row) => ({
        p: Number(row.p),
        q: Number(row.q) || 0,
        n: String(row.n || ''),
        c: String(row.c || ''),
      }))
  } catch {
    return []
  }
}

/**
 * OpenCode plugins run inside the `opencode serve` process, whose parent has
 * already exited (broken chain). The window-bearing process is the TUI
 * `opencode.exe` (command line WITHOUT `serve`), whose ancestors reach the
 * terminal. Pick the most recently started TUI as a heuristic for the active
 * session, then climb its ancestor chain.
 */
export function selectOpencodeTuiChain(processes) {
  const rows = Array.isArray(processes) ? processes : []
  const parents = new Map(rows.map((row) => [row.p, row.q]))
  const isTui = (row) => /(^|[\\/])opencode(\.exe)?$/i.test(row.n) && !/\bserve\b/i.test(row.c)
  const tui = rows
    .filter(isTui)
    .sort((a, b) => b.p - a.p)[0]
  if (!tui) return []
  const chain = []
  const seen = new Set()
  let pid = tui.p
  while (pid > 1 && !seen.has(pid) && chain.length < PID_CHAIN_MAX_DEPTH) {
    seen.add(pid)
    chain.push(pid)
    pid = parents.get(pid) || 0
  }
  return chain
}

export function unixOpencodeSnapshotArgs() {
  return ['-axo', 'pid=,ppid=,comm=,args=']
}

/** Parse macOS/Linux `ps -axo pid=,ppid=,comm=,args=` output into snapshot rows. */
export function parseUnixOpencodeSnapshot(text) {
  const rows = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (!Number.isFinite(pid) || pid <= 1) continue
    rows.push({ p: pid, q: Number(match[2]) || 0, n: match[3] || '', c: match[4] || '' })
  }
  return rows
}

export function opencodeSnapshotScript() {
  return [
    '-NoProfile', '-NonInteractive', '-Command',
    '@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine | ' +
    'ForEach-Object { [pscustomobject]@{ p=[int]$_.ProcessId; q=[int]$_.ParentProcessId; ' +
    'n=[string]$_.Name; c=[string]$_.CommandLine } }) | ConvertTo-Json -Compress',
  ]
}

/** Capture the window-bearing TUI ancestor chain for OpenCode. Best-effort. */
export async function captureOpencodeTuiChain() {
  if (process.platform === 'win32') {
    const stdout = await execFileText('powershell.exe', opencodeSnapshotScript(), PID_CHAIN_SNAPSHOT_TIMEOUT_MS)
    return selectOpencodeTuiChain(parseOpencodeSnapshot(stdout))
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux') return []
  const stdout = await execFileText('ps', unixOpencodeSnapshotArgs(), PID_CHAIN_SNAPSHOT_TIMEOUT_MS)
  return selectOpencodeTuiChain(parseUnixOpencodeSnapshot(stdout))
}

export function createOpencodeChainResolver() {
  /** @type {Map<string, number[]>} */
  const chainCache = new Map()
  /** @type {Map<string, number>} */
  const failAt = new Map()
  /** @type {Map<string, Promise<number[]>>} */
  const inflight = new Map()

  async function ensureOpencodeChain(key) {
    const cached = chainCache.get(key)
    if (cached) return cached
    const failedAt = failAt.get(key)
    if (failedAt && Date.now() - failedAt < PID_CHAIN_FAIL_TTL_MS) return []
    const pending = inflight.get(key)
    if (pending) return pending
    const task = captureOpencodeTuiChain()
      .then((chain) => {
        if (chain.length) {
          if (chainCache.size >= PID_CHAIN_MAX_CACHED) {
            for (const stale of [...chainCache.keys()].slice(0, PID_CHAIN_MAX_CACHED / 2)) {
              chainCache.delete(stale)
            }
          }
          chainCache.set(key, chain)
        } else {
          failAt.set(key, Date.now())
        }
        return chain
      })
      .finally(() => inflight.delete(key))
    inflight.set(key, task)
    return task
  }

  return { ensureOpencodeChain }
}

export function createPidChainCache() {
  /** @type {Map<string, number[]>} `agentId:sessionId` -> 进程链（由内向外） */
  const pidChainCache = new Map()
  const pidChainInflight = new Map()
  const pidChainFailAt = new Map()

  async function ensurePidChain(key, hookPpid) {
    const cached = pidChainCache.get(key)
    if (cached) return cached
    const failedAt = pidChainFailAt.get(key)
    if (failedAt && Date.now() - failedAt < PID_CHAIN_FAIL_TTL_MS) return []
    const pending = pidChainInflight.get(key)
    if (pending) return pending
    const task = capturePidChain(hookPpid)
      .then((chain) => {
        if (chain.length) {
          if (pidChainCache.size >= PID_CHAIN_MAX_CACHED) {
            for (const stale of [...pidChainCache.keys()].slice(0, PID_CHAIN_MAX_CACHED / 2)) {
              pidChainCache.delete(stale)
            }
          }
          pidChainCache.set(key, chain)
        } else {
          pidChainFailAt.set(key, Date.now())
        }
        return chain
      })
      .finally(() => pidChainInflight.delete(key))
    pidChainInflight.set(key, task)
    return task
  }

  return { ensurePidChain }
}
