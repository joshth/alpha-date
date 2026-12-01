import "./setup"
import { test } from "node:test"
import assert from "node:assert/strict"
import { PGlite } from "@electric-sql/pglite"
import { drizzle } from "drizzle-orm/pglite"
import { migrate } from "drizzle-orm/pglite/migrator"
import * as schema from "@/lib/_stubs/schema"

test("0006 leaves a differently shaped safety_events table alone and uses lab_safety_events", async () => {
  const client = new PGlite("memory://")
  const db = drizzle(client, { schema })
  try {
    // Synthetic stand-in for another project's table of the same name.
    await client.exec(`create table safety_events (id text primary key, payload jsonb not null, prev_hash text, recorded_at timestamptz);
      insert into safety_events values ('one', '{}', null, null)`)
    await migrate(db, { migrationsFolder: "drizzle" })
    const kept = await client.query<{ id: string }>(`select id from safety_events`)
    assert.deepEqual(kept.rows, [{ id: "one" }])
    const recordedAt = new Date("2026-11-30T00:00:00Z")
    await db.insert(schema.safetyEvents).values({ outcome: "safe", categories: [], recordedAt })
    assert.deepEqual(await db.select().from(schema.safetyEvents), [{ outcome: "safe", categories: [], recordedAt }])
  } finally {
    await client.close()
  }
})
