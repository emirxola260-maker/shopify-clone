-- AlterTable
ALTER TABLE "Dispute" ADD COLUMN     "stripeCreatedAt" TIMESTAMP(3);

-- ───────────── hand-written: data only, no schema change ─────────────

-- Phase 7 adds a `marketing` permission so that mailing the whole subscriber list is its own right
-- instead of riding `customers:write`. The built-in roles (owner, admin, staff, limited) are code —
-- `src/server/permissions.ts` — so they need no migration at all. Custom roles are rows: one per
-- store per role name, each holding Better Auth's permission object as a plain JSON *string* in
-- "organizationRole"."permission" (the model comment says `JSON: { resource: [actions] }`). So this
-- is a cast-and-merge on a text column, not a schema change, and it is why this migration has no
-- second ALTER.
--
-- The rule it applies is the one the vocabulary change states: marketing follows `customers:write`.
-- Every custom role that can already mail the list today keeps being able to tomorrow; a role with
-- `customers:["read"]` only, or with no customers key at all, is left exactly as it was.
--
-- This lands in the same commit as `marketing` joining STAFF_RESOURCES
-- (src/server/modules/staff/roles.ts). It has to: `normalizeMatrix` drops any resource not in that
-- array, so a row migrated here and then read by code without the vocabulary would be silently
-- discarded the next time anyone saved that role.
--
-- Why a DO block rather than one UPDATE. `permission` is text, and nothing in the database constrains
-- it to be JSON — `parseStoredPermission` (roles.ts) returns {} for a value it cannot parse, and the
-- suite pins that with a role whose permission is the literal `{not json`. A bare
-- `WHERE permission::jsonb ? 'customers'` casts every row, so one unparseable row raises
-- `invalid input syntax for type json` and takes the whole migration — including the ALTER above —
-- down with it. Proved against this database before the file was written. Casting per row under an
-- exception handler is the version that cannot: a row that is not JSON is skipped with a NOTICE and
-- left byte-identical. `jsonb_typeof(...) = 'object'` covers the other half — valid JSON that is an
-- array, a number or `null`, where `-> 'customers'` means nothing.
--
-- Two more refusals keep it honest. A value can be valid JSON and still not be representable as
-- jsonb — a `\u0000` escape raises 22P05 (untranslatable_character), not 22P02 — so the handler
-- names both. And `customers` has to be an ARRAY holding "write": jsonb's `?` also matches a scalar
-- string, and a role spelled `{"customers":"write"}` grants nothing in the app, so it gains nothing
-- here.
--
-- Safe to re-run, for every row and not only the ones it wrote: a role that already carries a
-- `marketing` key is never touched. That is what makes a replay harmless after a merchant has
-- narrowed a role — un-ticking "manage" and keeping "view" leaves `{"marketing":["read"]}`, and a
-- second pass must not quietly hand the right to mail the list back. Rows that do not match are
-- never written at all.
--
-- On this machine `select count(*) from "organizationRole"` is 0, so this is a no-op here; the
-- integration case in group 1 is what proves the behaviour.

DO $$
DECLARE
  r      RECORD;
  parsed jsonb;
BEGIN
  FOR r IN SELECT "id", "permission" FROM "organizationRole" LOOP
    BEGIN
      parsed := r."permission"::jsonb;
    EXCEPTION WHEN invalid_text_representation OR untranslatable_character THEN
      RAISE NOTICE 'marketing permission backfill: organizationRole % holds a permission that cannot be read as JSON; left untouched', r."id";
      CONTINUE;
    END;
    IF jsonb_typeof(parsed) = 'object'
       AND jsonb_typeof(parsed -> 'customers') = 'array'
       AND (parsed -> 'customers') ? 'write'
       AND NOT (parsed ? 'marketing') THEN
      UPDATE "organizationRole"
         SET "permission" = (parsed || '{"marketing":["read","write"]}'::jsonb)::text
       WHERE "id" = r."id";
    END IF;
  END LOOP;
END $$;
