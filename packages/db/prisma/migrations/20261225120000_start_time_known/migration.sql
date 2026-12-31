-- Many divers record a date and no time of day. Those dives were stored at
-- midnight with nothing to say the midnight was a placeholder, so they were
-- shown as starting at 00:00 and matched as though they had.

--
-- One transaction, because Prisma does not open one: a backfill that stopped
-- halfway would leave the column in place and some dives still claiming 00:00.
BEGIN;

-- AlterTable
ALTER TABLE "dives" ADD COLUMN "startTimeKnown" BOOLEAN NOT NULL DEFAULT true;

-- Backfill, from the rows as they were imported.
--
-- Midnight alone proves nothing: some night dives really do start then. What
-- settles it is the spreadsheet row, which is kept exactly as it arrived. A row
-- counts as having no time only when it was placed at midnight and none of its
-- cells under a start-time heading says midnight. Everything else, including
-- any dive whose original row is missing, stays "known".

-- One raw row, to whether it gave a time of day. The headings are the ones the
-- importer accepts (packages/importers/src/tabular/mapping.ts), and the values
-- are the ways of writing midnight, since the dive is already known to be there.
CREATE FUNCTION pg_temp.row_says_midnight(raw jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (
    SELECT 1
    FROM jsonb_each_text(CASE WHEN jsonb_typeof(raw) = 'object' THEN raw ELSE '{}'::jsonb END) AS cell
    WHERE trim(BOTH '-' FROM regexp_replace(lower(cell.key), '[^a-z0-9]+', '-', 'g'))
            ~ '^(time-?in|start-?time|entry-?time)$'
      AND trim(cell.value) ~* '^(0+(\.0*)?|\.0+|0?0:00(:00)?|12:00(:00)?\s*am)$'
  )
$$;

CREATE TEMPORARY TABLE date_only_sources ON COMMIT DROP AS
SELECT s."id" AS "sourceId", p."diveId", p."isSelected"
FROM "dive_sources" s
JOIN "dive_field_provenance" p
  ON p."sourceId" = s."id" AND p."fieldPath" = 'startTimeLocal'
WHERE s."sourceKind" IN ('spreadsheet', 'xlsx')
  AND jsonb_typeof(s."rawPayload") = 'object'
  AND p."value" #>> '{}' LIKE '@date:%T00:00:00.000Z'
  AND NOT pg_temp.row_says_midnight(s."rawPayload");

-- What the source did not know is recorded against the source, because a dive's
-- columns are recomputed from its sources on every merge and every undo.
INSERT INTO "dive_field_provenance" ("diveId", "fieldPath", "sourceId", "value", "isSelected", "confidence")
SELECT "diveId", 'startTimeKnown', "sourceId", 'false'::jsonb, "isSelected", 1
FROM date_only_sources
ON CONFLICT DO NOTHING;

-- Only where that source is the one the dive is showing, and only while the
-- dive is still where the import put it: a time corrected by hand is a time.
UPDATE "dives" d
SET "startTimeKnown" = false
FROM date_only_sources o
WHERE o."diveId" = d."id"
  AND o."isSelected"
  AND d."startTimeLocal"::time = '00:00:00';

-- Imports waiting for review were read before this column existed.
UPDATE "import_rows" r
SET "observation" = r."observation" || '{"startTimeKnown": false}'::jsonb
FROM "import_batches" b
WHERE b."id" = r."batchId"
  AND b."sourceKind" IN ('spreadsheet', 'xlsx')
  AND b."status" NOT IN ('committed', 'reverted', 'failed')
  AND jsonb_typeof(r."raw") = 'object'
  AND jsonb_typeof(r."observation") = 'object'
  AND r."observation" ->> 'startTimeLocal' LIKE '@date:%T00:00:00.000Z'
  AND NOT pg_temp.row_says_midnight(r."raw");

-- And were matched by the rule this replaces, so a merge nobody confirmed goes
-- back to being a question.
UPDATE "import_rows" r
SET "decision" = 'pending', "decidedBy" = NULL
FROM "import_batches" b
WHERE b."id" = r."batchId"
  AND b."status" NOT IN ('committed', 'reverted', 'failed')
  AND r."decision" = 'merge'
  AND r."decidedBy" IS DISTINCT FROM 'user'
  AND NOT COALESCE(r."matchReasons" @> '[{"signal": "sourceRef"}]'::jsonb, false)
  AND (
    r."observation" -> 'startTimeKnown' = 'false'::jsonb
    OR EXISTS (SELECT 1 FROM "dives" d WHERE d."id" = r."matchDiveId" AND NOT d."startTimeKnown")
  );

DROP FUNCTION pg_temp.row_says_midnight(jsonb);

COMMIT;
