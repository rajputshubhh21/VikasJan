-- VikasJan Security Hardening Script (Supabase / PostgreSQL)
-- Run this in Supabase Dashboard -> SQL Editor to add database-level protection.

-- 1. Enable Row Level Security (RLS) on core tables
ALTER TABLE IF EXISTS public.complaints ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.complaint_updates ENABLE ROW LEVEL SECURITY;

-- 2. Basic Input Length & Sanity Constraints (prevents oversized payload / DoS attacks)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaints_name_length_chk'
  ) THEN
    ALTER TABLE public.complaints
      ADD CONSTRAINT complaints_name_length_chk CHECK (char_length(name) <= 150);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaints_location_length_chk'
  ) THEN
    ALTER TABLE public.complaints
      ADD CONSTRAINT complaints_location_length_chk CHECK (char_length(location) <= 500);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaints_description_length_chk'
  ) THEN
    ALTER TABLE public.complaints
      ADD CONSTRAINT complaints_description_length_chk CHECK (char_length(description) <= 3000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaints_address_length_chk'
  ) THEN
    ALTER TABLE public.complaints
      ADD CONSTRAINT complaints_address_length_chk CHECK (char_length(address) <= 500);
  END IF;
END $$;

-- 3. Security Audit Log Table (tracks admin/government actions & suspicious events)
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  actor TEXT,
  details JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

-- Block public read/write to audit logs (only service_role / SQL editor can view)
DROP POLICY IF EXISTS "No public access to audit logs" ON public.security_audit_logs;
CREATE POLICY "No public access to audit logs"
  ON public.security_audit_logs
  FOR ALL
  USING (false)
  WITH CHECK (false);

-- 4. Anti-Spam Rate Limiting Trigger for Complaints
-- Blocks more than 5 complaints from the same citizen_id/email within 10 minutes.
CREATE OR REPLACE FUNCTION public.check_complaint_rate_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  recent_count INTEGER;
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    SELECT COUNT(*) INTO recent_count
    FROM public.complaints
    WHERE user_id = NEW.user_id
      AND created_at > now() - interval '10 minutes';

    IF recent_count >= 5 THEN
      INSERT INTO public.security_audit_logs (event_type, actor, details)
      VALUES ('rate_limit_blocked', NEW.user_id::text, jsonb_build_object('table', 'complaints'));
      RAISE EXCEPTION 'Too many complaints submitted in a short time. Please wait 10 minutes and try again.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_complaint_rate_limit ON public.complaints;
CREATE TRIGGER trg_complaint_rate_limit
  BEFORE INSERT ON public.complaints
  FOR EACH ROW
  EXECUTE FUNCTION public.check_complaint_rate_limit();

-- 5. Storage Bucket Protection (recommended manual verification in Supabase Dashboard):
--    - Bucket: complaint-photos
--    - Keep bucket PRIVATE (not public) so only signed URLs can view photos.
--    - Restrict allowed MIME types to: image/jpeg, image/png, image/webp
--    - Restrict max file size to: 5 MB (5242880 bytes)
