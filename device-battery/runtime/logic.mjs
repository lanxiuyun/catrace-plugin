/** Pure helpers for the device-battery sidecar: config normalization, threshold buckets, publish decisions. */

export const DEFAULT_CONFIG = {
  threshold: 20,
  critical: 10,
  intervalMinutes: 10,
  mutedDevices: [],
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

/** Keep only devices Windows actually reported a battery for; drop muted ids. */
export function selectableDevices(devices, config) {
  const muted = new Set(config.mutedDevices)
  return (Array.isArray(devices) ? devices : []).filter(
    (d) => d && typeof d.id === 'string' && d.battery != null && !muted.has(d.id),
  )
}
