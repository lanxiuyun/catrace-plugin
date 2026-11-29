/** device-battery Toast card — minimal single-line: device icon, name, battery glyph, percent.
 *  apple-design notes: one row, hierarchy via weight/size, severity color only on the battery
 *  fill + percent, compositor-only mount animation (battery fill scaleX), reduced-motion
 *  fallbacks, countdown bar = determinate timer (linear is correct, not gesture-driven). */
const React = globalThis.__CATRACE_REACT__
if (!React?.createElement || !React.useState) throw new Error('Catrace React runtime missing')
const { createElement: h } = React

const STYLE_ID = 'catrace-plugin-device-battery-card-css-20261129'
const CSS = `
.db-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  box-sizing: border-box;
  gap: 0;
  color: var(--ct-text);
}
.db-card * { box-sizing: border-box; }
.db-card .row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.625rem;
}
.db-card .who {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  flex: 1;
}
.db-card .kind-tile {
  flex-shrink: 0;
  width: 2.375rem;
  height: 2.375rem;
  border-radius: 0.75rem;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--ct-surface-2);
  color: var(--ct-text);
  user-select: none;
}
.db-card .kind-tile svg { width: 1.3125rem; height: 1.3125rem; display: block; }
.db-card .device-name {
  margin: 0;
  min-width: 0;
  flex: 1;
  font-size: 0.9375rem;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.01em;
  color: var(--ct-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.db-card .batt {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--ct-text);
}
.db-card .batt.is-low { color: var(--ct-warning); }
.db-card .batt.is-critical { color: var(--ct-error); }
.db-card .batt svg { display: block; }
.db-card .batt-fill { transform-origin: left center; animation: db-gauge-in 600ms cubic-bezier(0.32, 0.72, 0, 1); transition: width 450ms cubic-bezier(0.32, 0.72, 0, 1); }
.db-card .batt-pct {
  font-size: 0.9375rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  color: var(--ct-text);
}
.db-card .batt.is-low .batt-pct { color: var(--ct-warning-strong); }
.db-card .batt.is-critical .batt-pct { color: var(--ct-error-strong); }
.db-card .ops {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
  margin: -0.25rem -0.25rem 0 0;
}
.db-card .op {
  width: 1.75rem;
  height: 1.75rem;
  border: none;
  background: transparent;
  border-radius: 0.375rem;
  color: var(--ct-text-subtle);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  transition: background 100ms ease-out, color 100ms ease-out, transform 100ms ease-out;
}
.db-card .op:hover { background: var(--ct-surface-2); color: var(--ct-text); }
.db-card .op:active { transform: scale(0.94); }
.db-card .op svg { width: 1rem; height: 1rem; display: block; }
.db-card .bar {
  height: 0.125rem;
  border-radius: 999px;
  background: var(--ct-accent);
  transform-origin: left center;
  animation: db-card-shrink var(--toast-auto-hide-ms, 10000ms) linear forwards;
  margin: 0.5rem 0 0;
}
.db-card .bar.is-low { background: var(--ct-warning); }
.db-card .bar.is-critical { background: var(--ct-error); }
.db-card .bar.paused { animation-play-state: paused; }
@keyframes db-card-shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@keyframes db-gauge-in { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@media (prefers-reduced-motion: reduce) {
  .db-card .batt-fill { animation: none; transition: none; }
  .db-card .bar { animation: none; opacity: 0.55; }
  .db-card .op { transition: none; }
  .db-card .op:active { transform: none; }
}
`

function ensureStyles() {
  if (typeof document === 'undefined') return
  document.querySelectorAll('style[id^="catrace-plugin-device-battery-card-css"]').forEach(node => { if (node.id !== STYLE_ID) node.remove() })
  let el = document.getElementById(STYLE_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  el.textContent = plugin.theme.css(CSS)
}

function svgIcon(paths, viewBox = '0 0 24 24') {
  return h('svg', { viewBox, fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true', width: '1.3125rem', height: '1.3125rem' }, ...paths)
}
const stroke = { stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round' }

function IconMouse() {
  return svgIcon([
          h('rect', { x: '5', y: '2', width: '14', height: '20', rx: '7', ...stroke }),
          h('path', { d: 'M12 6v4', ...stroke }),
  ])
}
function IconKeyboard() {
  return svgIcon([
          h('path', { d: 'M10 8h.01', ...stroke }),
          h('path', { d: 'M12 12h.01', ...stroke }),
          h('path', { d: 'M14 8h.01', ...stroke }),
          h('path', { d: 'M16 12h.01', ...stroke }),
          h('path', { d: 'M18 8h.01', ...stroke }),
          h('path', { d: 'M6 8h.01', ...stroke }),
          h('path', { d: 'M7 16h10', ...stroke }),
          h('path', { d: 'M8 12h.01', ...stroke }),
          h('rect', { width: '20', height: '16', x: '2', y: '4', rx: '2', ...stroke }),
  ])
}
function IconHeadset() {
  return svgIcon([
          h('path', { d: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3', ...stroke }),
  ])
}
function IconSpeaker() {
  return svgIcon([
          h('rect', { width: '16', height: '20', x: '4', y: '2', rx: '2', ...stroke }),
          h('path', { d: 'M12 6h.01', ...stroke }),
          h('circle', { cx: '12', cy: '14', r: '4', ...stroke }),
          h('path', { d: 'M12 14h.01', ...stroke }),
  ])
}
function IconGamepad() {
  return svgIcon([
          h('line', { x1: '6', x2: '10', y1: '11', y2: '11', ...stroke }),
          h('line', { x1: '8', x2: '8', y1: '9', y2: '13', ...stroke }),
          h('line', { x1: '15', x2: '15.01', y1: '12', y2: '12', ...stroke }),
          h('line', { x1: '18', x2: '18.01', y1: '10', y2: '10', ...stroke }),
          h('path', { d: 'M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z', ...stroke }),
  ])
}
function IconBluetooth() {
  return svgIcon([
          h('path', { d: 'm7 7 10 10-5 5V2l5 5L7 17', ...stroke }),
  ])
}
function IconClose() {
  return svgIcon([h('path', { d: 'M7 7l10 10M17 7L7 17', stroke: 'currentColor', strokeWidth: '1.7', strokeLinecap: 'round' })])
}

const ICONS = { mouse: IconMouse, keyboard: IconKeyboard, headset: IconHeadset, speaker: IconSpeaker, gamepad: IconGamepad, other: IconBluetooth }

/** 设备类型：payload.kind 优先，其次按名字猜。 */
function resolveKind(payload, event) {
  const kind = String(payload.kind || '').toLowerCase()
  if (ICONS[kind]) return kind
  const text = `${payload.deviceName || ''} ${event.title || ''}`.toLowerCase()
  if (/耳机|耳麦|headset|headphone|earbud|airpod|音麦/.test(text)) return 'headset'
  if (/音箱|speaker|音响/.test(text)) return 'speaker'
  if (/键盘|keyboard/.test(text)) return 'keyboard'
  if (/鼠标|mouse/.test(text)) return 'mouse'
  if (/手柄|gamepad|controller/.test(text)) return 'gamepad'
  return 'other'
}

/** 电池图形：外壳 + 电极 + 随电量伸缩的填充块（挂载时 scaleX 充入，compositor-only）。 */
function BatteryGlyph({ percent, hasBattery }) {
  const p = hasBattery ? Math.max(0, Math.min(100, percent)) : 0
  const w = p <= 0 ? 0 : Math.max(1.1, (p / 100) * 12)
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true', width: '1.5rem', height: '1.5rem' },
    h('rect', { x: '2', y: '7', width: '16', height: '10', rx: '2.5', stroke: 'currentColor', strokeWidth: '1.6' }),
    h('path', { d: 'M21.5 10v4', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round' }),
    h('rect', { x: '4', y: '9', width: w, height: '6', rx: '1', fill: 'currentColor', className: 'batt-fill' }))
}

export default function DeviceBatteryCard({ event = {}, isHovered = false, onClose, onAction }) {
  ensureStyles()
  const payload = event.payload || {}
  const kind = resolveKind(payload, event)
  const deviceName = String(payload.deviceName || String(event.title || '').replace(/\s*电量不足.*$/, '').trim() || '').trim() || '设备'
  const battery = Number(payload.battery)
  const hasBattery = Number.isFinite(battery) && battery >= 0 && battery <= 100
  const bucket = String(payload.bucket || '')
  const charging = payload.charging === true
  const isCritical = bucket === 'critical' || (hasBattery && battery <= 10)
  const isLow = bucket === 'low' || (hasBattery && battery <= 20)
  const fillClass = isCritical ? 'is-critical' : isLow ? 'is-low' : ''
  const Icon = ICONS[kind] || IconBluetooth
  const pctText = charging ? `${hasBattery ? battery + '%' : ''}⚡充电中` : hasBattery ? `${battery}%` : '—'
  const children = [
    h('div', { key: 'header', className: 'row-top' },
      h('div', { className: 'who' },
        h('div', { className: 'kind-tile', title: kind === 'other' ? '设备' : undefined }, Icon()),
        h('h2', { className: 'device-name', title: deviceName }, deviceName),
        h('span', { className: `batt ${fillClass}`.trim() },
          BatteryGlyph({ percent: battery, hasBattery }),
          h('span', { className: 'batt-pct' }, pctText))),
      h('div', { className: 'ops' },
        h('button', { type: 'button', className: 'op', title: '关闭', 'aria-label': '关闭通知', onClick: click => { click.stopPropagation(); onClose?.() } }, IconClose()))),
  ]
  // 自动消失的卡带剩余时间条（hover 暂停）；常驻卡没有时间概念，不出条。
  if (!event.sticky) children.push(h('div', { key: 'bar', className: `bar${isHovered ? ' paused' : ''} ${fillClass}`.trim() }))
  return h('div', { className: 'db-card' }, children)
}
export { DeviceBatteryCard as Card }
