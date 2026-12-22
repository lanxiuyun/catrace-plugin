import assert from 'node:assert/strict'
import test from 'node:test'
import { parseWmctrlWindows, selectLinuxWindow } from './focus-linux.mjs'

test('parseWmctrlWindows reads id, pid and title', () => {
  const rows = parseWmctrlWindows([
    '0x04600007  0 6980  0 0 1200 800 host OC | opencode 会话',
    '0x04800001  1 2222  10 20 800 600 host other window',
    'malformed',
  ].join('\n'))
  assert.deepEqual(rows, [
    { id: '0x04600007', pid: 6980, title: 'OC | opencode 会话' },
    { id: '0x04800001', pid: 2222, title: 'other window' },
  ])
})

test('selectLinuxWindow prefers matching session title among chain windows', () => {
  const rows = [
    { id: '0x1', pid: 1392, title: 'OC | 会话 B' },
    { id: '0x2', pid: 1392, title: 'OC | 会话 A' },
    { id: '0x3', pid: 9999, title: 'OC | 会话 A' },
  ]
  assert.equal(selectLinuxWindow(rows, [6980, 1392], '会话 A').id, '0x2')
  assert.equal(selectLinuxWindow(rows, [6980, 1392], '不存在').id, '0x1')
  assert.equal(selectLinuxWindow(rows, [1234], '会话 A'), null)
})
