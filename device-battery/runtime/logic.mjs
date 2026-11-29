/** Pure helpers for the device-battery sidecar: config normalization, threshold buckets, publish decisions. */

/** 卡片图标的手动覆盖值（设置页点击循环）。 */
export const ICON_KINDS = ['mouse', 'keyboard', 'headset', 'speaker', 'gamepad']

export const DEFAULT_CONFIG = {
  threshold: 20,
  critical: 10,
  intervalMinutes: 10,
  mutedDevices: [],
  deviceKinds: {},
}

export const MIN_INTERVAL_MINUTES = 1
export const MAX_INTERVAL_MINUTES = 120
/** Below the low threshold, but not yet back `RESET_MARGIN` above it, keeps the notified latch. */
export const RESET_MARGIN = 5

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** Merge user config over defaults; every field clamped to its legal range. */
export function normalizeConfig(input = {}, previous = DEFAULT_CONFIG) {
  const prev = { ...DEFAULT_CONFIG, ...previous }
  const threshold = clampInt(input.threshold ?? prev.threshold, 5, 50, prev.threshold)
  const maxCritical = Math.max(1, threshold - 1)
  const critical = clampInt(input.critical ?? prev.critical, 1, maxCritical, Math.min(prev.critical, maxCritical))
  const muted = Array.isArray(input.mutedDevices)
    ? [...new Set(input.mutedDevices.filter((v) => typeof v === 'string' && v.trim()))]
    : prev.mutedDevices
  const kinds = { ...prev.deviceKinds }
  if (input.deviceKinds && typeof input.deviceKinds === 'object' && !Array.isArray(input.deviceKinds)) {
    for (const [id, kind] of Object.entries(input.deviceKinds)) {
      if (typeof id === 'string' && id.trim()) {
        if (typeof kind === 'string' && ICON_KINDS.includes(kind)) kinds[id] = kind
        else delete kinds[id]
      }
    }
  }
  return {
    threshold,
    critical,
    intervalMinutes: clampInt(
      input.intervalMinutes ?? prev.intervalMinutes,
      MIN_INTERVAL_MINUTES,
      MAX_INTERVAL_MINUTES,
      prev.intervalMinutes,
    ),
    mutedDevices: muted,
    deviceKinds: kinds,
  }
}

/**
 * Battery level → bucket.
 * - `critical` / `low`: at or below the thresholds → notify (once per bucket).
 * - `recover`: above the low threshold but inside the reset margin → keep the old latch,
 *   so a level hovering right at the threshold does not flap.
 * - `ok`: clearly recharged → clear the latch.
 */
export function bucketFor(level, config) {
  if (level <= config.critical) return 'critical'
  if (level <= config.threshold) return 'low'
  if (level < config.threshold + RESET_MARGIN) return 'recover'
  return 'ok'
}

/**
 * Decide what a poll result means for one device, given the previous latch.
 * Returns `{ notify, clearLatch, bucket }`.
 */
export function decideNotify(level, previousBucket, config) {
  const bucket = bucketFor(level, config)
  const notify = (bucket === 'critical' || bucket === 'low') && previousBucket !== bucket
  const clearLatch = bucket === 'ok' && !!previousBucket
  return { notify, clearLatch, bucket }
}

/** 设备类型（卡片图标用）：按名字归类，猜不出就是 other（蓝牙图标）。 */
export function deviceKindOf(name) {
  const text = String(name || '').toLowerCase()
  if (/耳机|耳麦|headset|headphone|earbud|airpod/.test(text)) return 'headset'
  if (/音箱|speaker|音响/.test(text)) return 'speaker'
  if (/键盘|keyboard/.test(text)) return 'keyboard'
  if (/鼠标|mouse/.test(text)) return 'mouse'
  if (/手柄|gamepad|controller/.test(text)) return 'gamepad'
  return 'other'
}

/** Keep only devices Windows actually reported a battery for; drop muted ids. */
export function selectableDevices(devices, config) {
  const muted = new Set(config.mutedDevices)
  return (Array.isArray(devices) ? devices : []).filter(
    (d) => d && typeof d.id === 'string' && d.battery != null && !muted.has(d.id),
  )
}
