// Fixed-window request limiter held in memory, keyed by caller (normally the client IP).
// Each server instance counts separately, so this bounds abuse of a single instance; production
// should put its shared limiter in front of the same routes.

export interface RateLimitResult { allowed: boolean; retryAfterSeconds: number }

export function createRateLimiter(options: { limit: number; windowMs: number; now?: () => number; maxKeys?: number }) {
  const { limit, windowMs, now = Date.now, maxKeys = 10_000 } = options
  const windows = new Map<string, { count: number; resetAt: number }>()

  return (key: string): RateLimitResult => {
    const time = now()
    let entry = windows.get(key)
    if (!entry || entry.resetAt <= time) {
      if (windows.size >= maxKeys) {
        for (const [k, v] of windows) if (v.resetAt <= time) windows.delete(k)
        // Still full of live windows: fall back to one shared bucket rather than grow without bound.
        if (windows.size >= maxKeys && !windows.has(key)) key = "overflow"
      }
      entry = windows.get(key)
      if (!entry || entry.resetAt <= time) {
        entry = { count: 0, resetAt: time + windowMs }
        windows.set(key, entry)
      }
    }
    entry.count += 1
    return { allowed: entry.count <= limit, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - time) / 1000)) }
  }
}

/** Client address as reported by the hosting proxy; callers without one share a single bucket. */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown"
}
