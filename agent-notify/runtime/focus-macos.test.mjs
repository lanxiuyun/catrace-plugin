import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMacActivateNameScript,
  buildMacActivateProcessScript,
  buildMacTerminalSelectScript,
  parseMacProcessList,
  selectMacTargetProcess,
} from './focus-macos.mjs'

test('parseMacProcessList reads pid and basename comm', () => {
  const rows = parseMacProcessList([
    '  6980 opencode',
    '  5788 /bin/zsh',
    '  1392 /Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    'bad line',
  ].join('\n'))
  assert.deepEqual(rows, [
    { pid: 6980, comm: 'opencode' },
    { pid: 5788, comm: 'zsh' },
    { pid: 1392, comm: 'Terminal' },
  ])
})

test('selectMacTargetProcess skips opencode and shells to reach the terminal app', () => {
  const rows = parseMacProcessList([
    '6980 opencode',
    '5788 zsh',
    '1392 Terminal',
    '900 launchd',
  ].join('\n'))
  assert.deepEqual(selectMacTargetProcess(rows, [6980, 5788, 1392, 900]), { pid: 1392, comm: 'Terminal' })
  assert.equal(selectMacTargetProcess(rows, [6980, 5788]), null)
})

test('mac focus scripts use argv for pid/title and UI scripting', () => {
  assert.match(buildMacActivateProcessScript(), /on run argv/)
  assert.match(buildMacActivateProcessScript(), /frontmost/)
  assert.match(buildMacActivateNameScript(), /whose name is targetName/)
  assert.match(buildMacTerminalSelectScript(), /selected tab of w to t/)
  assert.match(buildMacTerminalSelectScript(), /custom title of t/)
})
