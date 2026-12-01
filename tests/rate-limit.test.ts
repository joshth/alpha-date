import "./setup"
import { test } from "node:test"
import assert from "node:assert/strict"
import { clientIp, createRateLimiter } from "@/lib/rate-limit"
import { GET as search } from "@/app/api/search/route"

test("the limiter allows `limit` calls per key per window, then recovers", () => {
  let time = 1_000
  const check = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => time })
  assert.equal(check("a").allowed, true)
  assert.equal(check("a").allowed, true)
  assert.deepEqual(check("a"), { allowed: false, retryAfterSeconds: 60 })
  assert.equal(check("b").allowed, true)
  time += 60_000
  assert.equal(check("a").allowed, true)
})

test("the limiter stays bounded when more keys than maxKeys are live", () => {
  const check = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => 0, maxKeys: 2 })
  assert.equal(check("a").allowed, true)
  assert.equal(check("b").allowed, true)
  assert.equal(check("c").allowed, true)
  assert.equal(check("d").allowed, false)
})

test("clientIp uses the first forwarded address, then x-real-ip, then a shared bucket", () => {
  const ip = (headers: Record<string, string>) => clientIp(new Request("http://localhost/", { headers }))
  assert.equal(ip({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }), "203.0.113.7")
  assert.equal(ip({ "x-real-ip": "203.0.113.8" }), "203.0.113.8")
  assert.equal(ip({}), "unknown")
})

test("GET /api/search answers 429 with Retry-After once a client exceeds 30 requests a minute", async () => {
  const get = (ip: string) => search(new Request("http://localhost/api/search", { headers: { "x-forwarded-for": ip } }))
  for (let i = 0; i < 30; i++) assert.equal((await get("203.0.113.50")).status, 400)
  const limited = await get("203.0.113.50")
  assert.equal(limited.status, 429)
  assert.match(limited.headers.get("Retry-After") ?? "", /^\d+$/)
  assert.match((await limited.json()).error, /Too many requests/)
  assert.equal((await get("203.0.113.51")).status, 400)
})
