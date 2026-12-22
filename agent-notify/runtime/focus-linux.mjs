import { execFile } from 'node:child_process'
import { normalizePidChain } from './focus-windows.mjs'

const FOCUS_TIMEOUT_MS = 8_000

function execFileResult(file, args, timeoutMs = FOCUS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      resolve({ error, stdout: String(stdout || '') })
    })
  })
}

/** Parse `wmctrl -lpG` lines: id desktop pid x y w h host title. */
export function parseWmctrlWindows(text) {
  const rows = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*(0x[0-9a-fA-F]+)\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s*(.*)$/.exec(line)
    if (!match) continue
    rows.push({
      id: match[1],
      pid: Number(match[2]) || 0,
      title: match[3] || '',
    })
  }
  return rows
}

export function selectLinuxWindow(rows, pidChain, title = '') {
  const pids = new Set(normalizePidChain(pidChain))
  const candidates = (Array.isArray(rows) ? rows : []).filter((row) => pids.has(row.pid))
  if (!candidates.length) return null
  const wanted = String(title || '').trim().toLowerCase()
  if (wanted) {
    const matched = candidates.find((row) => String(row.title || '').toLowerCase().includes(wanted))
    if (matched) return matched
  }
  return candidates[0]
}

export async function focusExternalWindowLinux(pidChain, title = '') {
  const pids = normalizePidChain(pidChain)
  if (process.platform !== 'linux' || !pids.length) {
    return { ok: false, category: 'none', restored: 0, candidates: 0, inputPids: pids }
  }
  if (!process.env.DISPLAY) {
    return { ok: false, category: 'none', restored: 0, candidates: 0, inputPids: pids }
  }

  let targetId = ''
  let errorMessage = null
  const listed = await execFileResult('wmctrl', ['-lpG'])
  if (!listed.error) {
    const target = selectLinuxWindow(parseWmctrlWindows(listed.stdout), pids, title)
    if (target) targetId = target.id
  } else {
    errorMessage = String(listed.error.message || listed.error)
  }

  if (!targetId) {
    for (const pid of pids) {
      const found = await execFileResult('xdotool', ['search', '--onlyvisible', '--pid', String(pid)])
      if (found.error) {
        errorMessage = errorMessage || String(found.error.message || found.error)
        continue
      }
      const ids = found.stdout.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
      if (!ids.length) continue
      let chosen = ids[0]
      if (title) {
        const wanted = String(title).trim().toLowerCase()
        for (const id of ids) {
          const named = await execFileResult('xdotool', ['getwindowname', id], 2500)
          if (!named.error && String(named.stdout).toLowerCase().includes(wanted)) {
            chosen = id
            break
          }
        }
      }
      targetId = chosen
      break
    }
  }

  if (!targetId) {
    return { ok: false, category: 'none', restored: 0, candidates: 0, inputPids: pids, error: errorMessage }
  }

  let activated = await execFileResult('wmctrl', ['-ia', targetId])
  if (activated.error) {
    activated = await execFileResult('xdotool', ['windowactivate', '--sync', targetId])
  }
  const ok = !activated.error
  return {
    ok,
    category: ok ? 'terminal' : 'none',
    restored: ok ? 1 : 0,
    candidates: 1,
    inputPids: pids,
    error: ok ? null : String(activated.error && (activated.error.message || activated.error)),
  }
}
