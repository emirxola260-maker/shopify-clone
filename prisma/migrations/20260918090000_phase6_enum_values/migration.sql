-- Phase 6 (hardening tail): enum values the wave's own migration and code will use.
-- Alone in this file because Postgres refuses to use a value in the transaction that added it,
-- and `migrate deploy` wraps each migration file in one transaction. One file carries all four
-- (the same shape as 20260916130000_phase5_enum_values and 20260917090000_phase5b_enum_values)
-- so the parallel builders that follow never race on migration timestamps.
-- A bounce or a spam complaint reported by the email provider's webhook; both delivery logs learn it.
ALTER TYPE "NotificationDeliveryStatus" ADD VALUE 'BOUNCED';
ALTER TYPE "NotificationDeliveryStatus" ADD VALUE 'COMPLAINED';
ALTER TYPE "CampaignDeliveryStatus" ADD VALUE 'BOUNCED';
ALTER TYPE "CampaignDeliveryStatus" ADD VALUE 'COMPLAINED';
