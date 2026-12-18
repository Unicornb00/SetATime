-- =====================================================================
-- SetATime: a picture as your background
-- ---------------------------------------------------------------------
-- Run this in the Supabase SQL Editor (any time after the earlier updates).
-- Safe to run more than once.
--
-- Settings > Appearance lets you choose a picture. It is stored in your
-- existing "profile-photos" storage bucket, and only this one column is new.
-- =====================================================================

alter table public.profiles
  add column if not exists bg_image_url text;
