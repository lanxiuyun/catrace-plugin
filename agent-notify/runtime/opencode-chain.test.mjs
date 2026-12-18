import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseOpencodeSnapshot,
  selectOpencodeTuiChain,
  opencodeSnapshotScript,
} from './pid-chain.mjs'

const snapshot = [
  // server 进程：父进程已退出，命令行含 serve，不应被选中
  { p: 5400, q: 1, n: 'opencode.exe', c: 'C:\\...\\opencode.exe serve --service' },
  // TUI 进程：命令行不含 serve，祖先链到达终端
  { p: 13232, q: 6112, n: 'opencode.exe', c: '"C:\\...\\opencode.exe"' },
  { p: 6112, q: 11088, n: 'powershell.exe', c: 'C:\\Windows\\powershell.exe' },
  { p: 11088, q: 8680, n: 'WindowsTerminal.exe', c: 'WindowsTerminal.exe -d "D:\\proj"' },
  { p: 8680, q: 900, n: 'explorer.exe', c: 'C:\\Windows\\explorer.exe' },
]

test('parseOpencodeSnapshot reads JSON rows and ignores invalid ones', () => {
  const rows = parseOpencodeSnapshot(JSON.stringify([
    ...snapshot,
    { p: 'bad', q: 1, n: 'x', c: '' },
    { p: 1, q: 0, n: 'root', c: '' },
  ]))
  assert.equal(rows.length, snapshot.length)
  assert.equal(rows[0].p, 5400)
  assert.equal(rows[0].q, 1)
  assert.deepEqual(parseOpencodeSnapshot(''), [])
  assert.deepEqual(parseOpencodeSnapshot('not json'), [])
  assert.deepEqual(parseOpencodeSnapshot('{}'), [])
})

test('selectOpencodeTuiChain picks the TUI (no serve) and climbs to the terminal', () => {
  const chain = selectOpencodeTuiChain(snapshot)
  assert.deepEqual(chain, [13232, 6112, 11088, 8680, 900])
})

test('selectOpencodeTuiChain ignores the serve process even when it is the only opencode', () => {
  const onlyServe = [snapshot[0], snapshot[2], snapshot[3]]
  assert.deepEqual(selectOpencodeTuiChain(onlyServe), [])
})

test('selectOpencodeTuiChain prefers the most recent TUI when multiple exist', () => {
  const twoTuis = [
    ...snapshot,
    { p: 14000, q: 7000, n: 'opencode.exe', c: '"C:\\...\\opencode.exe"' },
    { p: 7000, q: 11100, n: 'cmd.exe', c: 'cmd.exe' },
  ]
  assert.deepEqual(selectOpencodeTuiChain(twoTuis), [14000, 7000, 11100])
})

test('selectOpencodeTuiChain handles empty input and broken parent links', () => {
  assert.deepEqual(selectOpencodeTuiChain([]), [])
  assert.deepEqual(selectOpencodeTuiChain(null), [])
  assert.deepEqual(selectOpencodeTuiChain([{ p: 13232, q: 0, n: 'opencode.exe', c: '"opencode.exe"' }]), [13232])
})

test('opencodeSnapshotScript emits a single powershell command with JSON output', () => {
  const args = opencodeSnapshotScript()
  assert.match(args[0], /-NoProfile/)
  assert.match(args[2], /-Command/)
  assert.match(args[3], /Get-CimInstance Win32_Process/)
  assert.match(args[3], /CommandLine/)
  assert.match(args[3], /ConvertTo-Json/)
})
