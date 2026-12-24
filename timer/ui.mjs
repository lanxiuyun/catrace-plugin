/** Timer plugin toast card — React function component via __CATRACE_REACT__ / __CATRACE_HEROUI__.
 * Contract: props.event (BusEvent), props.isHovered?; callbacks onClose / onAction(actionId)
 */
const React = globalThis.__CATRACE_REACT__ || {}
const { Button } = globalThis.__CATRACE_HEROUI__ || {}
if (!React?.createElement) throw new Error('Catrace React runtime missing (__CATRACE_REACT__)')
if (!Button) throw new Error('Catrace HeroUI runtime missing (__CATRACE_HEROUI__)')
const { createElement: h, useEffect, useState } = React

const STYLE_ID = 'catrace-plugin-timer-css'
const CSS = `
.ct-timer-card {
  display: flex; flex-direction: column; width: 100%; min-height: 0;
  --timer-accent: var(--accent);
  --timer-title: var(--accent-soft-foreground);
  --timer-body: color-mix(in oklab, var(--accent) 82%, var(--foreground) 18%);
  --timer-soft: var(--accent-soft);
  font-family: var(--ct-font-sans), 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif;
}
.ct-timer-card__head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.ct-timer-card__left { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
.ct-timer-card__icon {
  flex-shrink: 0; width: 1.5rem; height: 1.5rem; border-radius: 0.375rem;
  background: var(--timer-soft); color: var(--timer-accent);
  display: flex; align-items: center; justify-content: center;
}
.ct-timer-card__title {
  margin: 0; font-size: 0.9375rem; font-weight: 600; color: var(--timer-title);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ct-timer-card__close {
  flex-shrink: 0; width: 1.5rem; height: 1.5rem; min-width: 1.5rem; min-height: 1.5rem;
  margin: 0; padding: 0; border-radius: 0.375rem; color: var(--ct-text-subtle);
}
.ct-timer-card__close:hover { background: var(--timer-soft); color: var(--timer-accent); }
.ct-timer-card__progress {
  height: 0.125rem; border-radius: 1rem;
  background: linear-gradient(90deg, var(--timer-accent), var(--timer-soft));
  transform-origin: left center;
  animation: ct-timer-card-shrink var(--toast-auto-hide-ms, 8000ms) linear forwards;
  margin: 0.25rem 0 0.5rem;
}
.ct-timer-card__progress.is-paused { animation-play-state: paused; }
@keyframes ct-timer-card-shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }
.ct-timer-card__body {
  margin: 0; font-size: 0.8125rem; line-height: 1.45; color: var(--timer-body);
  white-space: pre-wrap; word-break: break-word;
}
.ct-timer-card__actions { display: flex; flex-wrap: wrap; justify-content:space-between; gap: 0.375rem; margin-top: 0.625rem; }
.ct-timer-card__choices { display:flex; flex-wrap:wrap; gap:.25rem; margin-top:.5rem; font-variant-numeric:tabular-nums; }
.ct-timer-card__choices .button { flex:1; min-width:3rem; padding:0 .25rem; }
.ct-timer-card__preview { font-size:.75rem; color:var(--ct-text-muted); flex-shrink:0; }
.ct-timer-card__action { height: 1.75rem; padding: 0 0.625rem; font-size: 0.75rem; font-weight: 600; }
`

function ensureStyles() {
  if (typeof document === 'undefined') return
  let el = document.getElementById(STYLE_ID)
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.appendChild(el) }
  el.textContent = plugin.theme.css(CSS)
}

function hexToRgba(hex, alpha) {
  const m = String(hex || '').trim().match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
  if (!m) return null
  let s = m[1]
  if (s.length === 3) s = s.split('').map((c) => c + c).join('')
  const r = parseInt(s.slice(0, 2), 16)
  const g = parseInt(s.slice(2, 4), 16)
  const b = parseInt(s.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function resolveTheme(event) {
  const p = (event && event.payload) || {}
  const accent =
    typeof p.accent_color === 'string' && /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$/.test(p.accent_color.trim())
      ? p.accent_color.trim().toLowerCase()
      : ''
  if (!accent) return null
  const soft = hexToRgba(accent, 0.12)
  return {
    '--accent': accent,
    '--accent-hover': accent,
    '--accent-soft': soft,
    '--accent-soft-foreground': accent,
    '--timer-accent': accent,
    '--timer-title': accent,
    '--timer-body': hexToRgba(accent, 0.82),
    '--timer-soft': soft,
  }
}

function clockIcon() {
  return h(
    'svg',
    {
      className: 'ct-timer-card__icon',
      width: 16,
      height: 16,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
    [
      h('circle', { key: 'face', cx: 12, cy: 12, r: 10 }),
      h('polyline', { key: 'hands', points: '12 6 12 12 16 14' }),
    ],
  )
}

export default function TimerCard({ event = {}, isHovered = false, onClose, onAction }) {
  useEffect(ensureStyles, [])
  const [expandedId, setExpandedId] = useState(null)
  const actions = Array.isArray(event.actions) ? event.actions : []
  const snoozes = actions.filter(action => /^snooze_\d+$/.test(action.id))
  const buttons = actions.filter(action => !snoozes.includes(action) && !['skip', 'dismiss'].includes(action.id))
  const expanded = expandedId === event.id && expandedId != null
  const chinese = event.payload?.locale?.startsWith('zh')
  const dismiss = actions.find(action => action.id === 'dismiss')
  const snoozeLabel = chinese ? '稍后提醒' : 'Snooze'
  return h('div', { className: 'ct-timer-card', style: resolveTheme(event) || {} },
    h('div', { className: 'ct-timer-card__head' },
      h('div', { className: 'ct-timer-card__left' }, clockIcon(), h('h2', { className: 'ct-timer-card__title' }, event.title || ''),
        event.payload?.preview ? h('span', { className: 'ct-timer-card__preview' }, chinese ? '测试' : 'Preview') : null),
      h(Button, {
        isIconOnly: true,
        size: 'sm',
        variant: 'ghost',
        className: 'ct-timer-card__close',
        'aria-label': chinese ? '关闭并忽略' : 'Close',
        onClick: () => dismiss && onAction ? onAction(dismiss.id) : onClose?.(),
      }, '×')),
    !event.sticky ? h('div', { key: event.id, className: `ct-timer-card__progress${isHovered ? ' is-paused' : ''}`, 'aria-hidden': 'true' }) : null,
    event.body ? h('p', { className: 'ct-timer-card__body' }, event.body) : null,
    actions.length ? h('div', { className: 'ct-timer-card__actions' },
      snoozes.length ? h(Button, {
        variant: 'secondary', size: 'sm', className: 'ct-timer-card__action', 'aria-expanded': expanded,
        onClick: () => setExpandedId(expanded ? null : event.id),
      }, snoozeLabel, h('span', { 'aria-hidden': true }, expanded ? '▴' : '▾')) : null,
      buttons.map(action =>
      h(Button, {
        key: action.id,
        size: 'sm',
        variant: action.id === 'ack' ? 'primary' : 'secondary',
        className: 'ct-timer-card__action',
        onClick: () => onAction?.(action.id),
      }, action.label))) : null,
    expanded ? h('div', { className: 'ct-timer-card__choices', role: 'group', 'aria-label': snoozeLabel },
      snoozes.map(action => h(Button, {
        key: action.id, size: 'sm', variant: 'tertiary', 'aria-label': action.label,
        onClick: () => onAction?.(action.id),
      }, `${action.id.slice(7)}${chinese ? ' 分钟' : ' min'}`))) : null)
}
