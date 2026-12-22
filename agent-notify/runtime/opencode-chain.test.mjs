import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseOpencodeSnapshot,
  parseUnixOpencodeSnapshot,
  selectOpencodeTuiChain,
  opencodeSnapshotScript,
  unixOpencodeSnapshotArgs,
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

test('parses macOS/Linux ps snapshots and recognizes TUI without serve', () => {
  const text = [
    '  5400     1 opencode /usr/local/bin/opencode serve',
    '  6980  5788 opencode /opt/opencode/bin/opencode',
    '  5788  1392 zsh -zsh',
    '  1392   900 Terminal /Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    '  9028  4092 opencode /usr/bin/opencode',
    '  4092  1392 bash -bash',
  ].join('\n')
  const rows = parseUnixOpencodeSnapshot(text)
  assert.equal(rows.length, 6)
  assert.equal(rows[1].p, 6980)
  assert.equal(rows[1].q, 5788)
  // 多 TUI 时仍按 pid 最大（最近启动）选择，并排除 serve。
  assert.deepEqual(selectOpencodeTuiChain(rows), [9028, 4092, 1392, 900])
  assert.deepEqual(unixOpencodeSnapshotArgs(), ['-axo', 'pid=,ppid=,comm=,args='])
  assert.deepEqual(parseUnixOpencodeSnapshot(''), [])
})
