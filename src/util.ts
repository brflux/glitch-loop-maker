export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function fmtClock(seconds: number): string {
  const safe = Math.max(0, seconds)
  const minutes = Math.floor(safe / 60)
  const rest = (safe - minutes * 60).toFixed(1).padStart(4, '0')
  return `${minutes}:${rest}`
}

export function fmtSeconds(seconds: number): string {
  return Math.max(0, seconds).toFixed(2)
}
