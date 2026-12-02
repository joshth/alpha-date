-- The pipeline's anonymous gate-outcome log was created as "safety_events" (0003), a name the
-- original project already uses for a differently shaped table. It now lives in
-- "lab_safety_events". Rows are moved, and the old table dropped, only when "safety_events"
-- has exactly the three columns 0003 created, so a foreign table of that name is never touched.
CREATE TABLE IF NOT EXISTS "lab_safety_events" (
	"outcome" text NOT NULL,
	"categories" jsonb NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_safety_events_recorded_at_idx" ON "lab_safety_events" USING btree ("recorded_at");
--> statement-breakpoint
DO $$
BEGIN
	IF (
		SELECT array_agg(column_name::text ORDER BY ordinal_position)
		FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = 'safety_events'
	) = ARRAY['outcome', 'categories', 'recorded_at'] THEN
		INSERT INTO "lab_safety_events" ("outcome", "categories", "recorded_at")
			SELECT "outcome", "categories", "recorded_at" FROM "safety_events";
		DROP TABLE "safety_events";
	END IF;
END $$;
