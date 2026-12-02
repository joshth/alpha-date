import { searchTerm } from "@/app/lab/actions"
import { clientIp, createRateLimiter } from "@/lib/rate-limit"

// A lexicon miss runs AI discovery, so each caller gets a small per-minute allowance.
const checkRate = createRateLimiter({ limit: 30, windowMs: 60_000 })

// Same safety-gated pipeline as the Lexicon Lab search box.
export async function GET(request: Request) {
  const rate = checkRate(clientIp(request))
  if (!rate.allowed) {
    return Response.json({ error: "Too many requests. Try again shortly." }, { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } })
  }
  const q = new URL(request.url).searchParams.get("q")?.trim()
  if (!q) return Response.json({ error: "Query parameter q is required." }, { status: 400 })
  return Response.json(await searchTerm(q))
}
