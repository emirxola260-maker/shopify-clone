-- Phase 5b: enum values the three areas' own migrations and code will use.
-- Alone in this file because Postgres refuses to use a value in the transaction that added it,
-- and `migrate deploy` wraps each migration file in one transaction. One file carries all three
-- (the same shape as 20260916130000_phase5_enum_values) so three parallel builders cannot race
-- on migration timestamps over three near-empty directories.
ALTER TYPE "EventSubjectType" ADD VALUE 'TRANSFER';
ALTER TYPE "NotificationKind" ADD VALUE 'STAFF_NEW_REVIEW';
ALTER TYPE "JobType" ADD VALUE 'CAMPAIGN_SEND';
