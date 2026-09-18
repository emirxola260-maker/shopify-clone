-- ───────────── hand-written: what Prisma's schema language cannot say ─────────────

-- One suppression per store per email regardless of case. The model's doc comment has always said
-- the address is "stored folded", but 20260918090100_phase6_groundwork enforced nothing: the
-- @@unique it created is a plain case-sensitive btree, so 'Ada@Example.com' and 'ada@example.com'
-- could both be suppressed in one store and a read that forgot to fold would miss the row it wanted.
-- This is the same shape the same wave gave Customer one model over
-- (Customer_storeId_email_lower_key): the Prisma-managed plain unique deliberately STAYS, because
-- the generated client's storeId_email compound selector is built from it and every future
-- `migrate diff` would put it back, and the case-folded unique sits beside it. Not partial — unlike
-- Customer, EmailSuppression.email is NOT NULL, so there is no null row to exempt.
-- No DO block guard here, unlike Customer: this table was created empty one migration ago and
-- nothing writes to it yet, so a collision is not possible. (Checked before writing this: zero rows.)

CREATE UNIQUE INDEX "EmailSuppression_storeId_email_lower_key" ON "EmailSuppression" ("storeId", lower("email"));
