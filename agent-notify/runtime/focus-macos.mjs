import { execFile } from 'node:child_process'
import { normalizePidChain } from './focus-windows.mjs'

const FOCUS_TIMEOUT_MS = 8_000

const SKIP_PROCESSES = new Set([
  'opencode',
  'opencode.exe',
  'node',
  'node.exe',
  'sh',
  'bash',
  'zsh',
  'fish',
  'pwsh',
  'powershell',
  'login',
  'sudo',
  'env',
  'launchd',
  'init',
])

function execFileResult(file, args, timeoutMs = FOCUS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      resolve({ error, stdout: String(stdout || '') })
    })
  })
}

function baseName(value) {
  const text = String(value || '').trim()
  const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return (slash >= 0 ? text.slice(slash + 1) : text).trim()
}

/** Parse `ps -p <pids> -o pid=,comm=` output. */
export function parseMacProcessList(text) {
  const rows = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (!Number.isFinite(pid) || pid <= 1) continue
    rows.push({ pid, comm: baseName(match[2]) })
  }
  return rows
}

/** Pick the terminal/editor process from a pid chain (inner -> outer). */
export function selectMacTargetProcess(rows, pidChain) {
  const byPid = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.pid, row.comm]))
  for (const pid of normalizePidChain(pidChain)) {
    const comm = byPid.get(pid)
    if (!comm) continue
    if (SKIP_PROCESSES.has(comm.toLowerCase())) continue
    return { pid, comm }
  }
  return null
}

export function buildMacActivateProcessScript() {
  return [
    'on run argv',
    '  set targetPid to (item 1 of argv) as integer',
    '  tell application "System Events"',
    '    set frontmost of first application process whose unix id is targetPid to true',
    '  end tell',
    '  return true',
    'end run',
  ].join('\n')
}

export function buildMacActivateNameScript() {
  return [
    'on run argv',
    '  set targetName to item 1 of argv',
    '  tell application "System Events"',
    '    set frontmost of first application process whose name is targetName to true',
    '  end tell',
    '  return true',
    'end run',
  ].join('\n')
}

export function buildMacTerminalSelectScript() {
  return [
    'on run argv',
    '  set wanted to item 1 of argv',
    '  tell application "Terminal"',
    '    repeat with w in windows',
    '      repeat with t in tabs of w',
    '        try',
    '          set tabTitle to (custom title of t) & " " & (name of t)',
    '          if tabTitle contains wanted then',
    '            set selected tab of w to t',
    '            set index of w to 1',
    '            activate',
    '            return true',
    '          end if',
    '        end try',
    '      end repeat',
    '    end repeat',
    '  end tell',
    '  return false',
    'end run',
  ].join('\n')
}

function okResult(ok, category, inputPids, error = null) {
  return {
    ok,
    category: ok ? category : 'none',
    restored: ok ? 1 : 0,
    candidates: ok ? 1 : 0,
    inputPids,
    error,
  }
}

export async function focusExternalWindowMacos(pidChain, title = '') {
  const pids = normalizePidChain(pidChain)
  if (process.platform !== 'darwin' || !pids.length) {
    return { ok: false, category: 'none', restored: 0, candidates: 0, inputPids: pids }
  }
  const list = await execFileResult('ps', ['-p', pids.join(','), '-o', 'pid=,comm='])
  const target = selectMacTargetProcess(parseMacProcessList(list.stdout), pids)
  if (!target) return okResult(false, 'none', pids, list.error ? String(list.error.message || list.error) : null)

  let tabSelected = false
  if (title && /^Terminal$/i.test(target.comm)) {
    const selected = await execFileResult('osascript', ['-e', buildMacTerminalSelectScript(), String(title)])
    tabSelected = !selected.error && /true/i.test(selected.stdout)
  }

  let activated = await execFileResult('osascript', ['-e', buildMacActivateProcessScript(), String(target.pid)])
  if (activated.error) {
    activated = await execFileResult('osascript', ['-e', buildMacActivateNameScript(), target.comm])
  }
  if (activated.error) {
    activated = await execFileResult('open', ['-a', target.comm])
  }
  const ok = !activated.error || tabSelected
  return okResult(ok, 'terminal', pids, activated.error ? String(activated.error.message || activated.error) : null)
}
