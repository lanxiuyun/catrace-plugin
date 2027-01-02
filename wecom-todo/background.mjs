/** Persist activity pulse; sidecar handles finish on resolved. */
if (!plugin || !plugin.activity || !plugin.log) {
  throw new Error('Catrace plugin API missing (plugin facade)')
}

const PULSE_KEY = 'activity_pulse'

async function writePulse(active) {
  try {
    if (plugin.storage && typeof plugin.storage.set === 'function') {
      await plugin.storage.set(PULSE_KEY, { active: !!active, at: Date.now() })
    }
  } catch {
    /* ignore */
  }
}

async function tickActivity() {
  try {
    // 此刻是否在电脑前：优先 getNow，旧宿主没有该接口时退回分钟级 get
    const activity = await (typeof plugin.activity.getNow === 'function'
      ? plugin.activity.getNow()
      : plugin.activity.get())
    await writePulse(!!(activity && activity.active))
  } catch (e) {
    await plugin.log.warn('plugin.activity read failed', { error: String(e) })
  }
}

setInterval(() => {
  tickActivity().catch(() => {})
}, 5000)
tickActivity().catch(() => {})

await plugin.log.info('wecom-todo background loaded')
