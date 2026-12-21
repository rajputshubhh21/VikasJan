-- ====================================================================
-- VikasJan | Supabase Database Schema & Setup Script
-- Run this in the Supabase Dashboard -> SQL Editor -> New query
-- ====================================================================

-- 1. Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. Create the complaints table
CREATE TABLE IF NOT EXISTS public.complaints (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tracking_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  category TEXT NOT NULL,
  area TEXT NOT NULL,
  address TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'Normal',
  status TEXT NOT NULL DEFAULT 'Submitted',
  location TEXT DEFAULT '',
  photo_path TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_complaints_tracking_id ON public.complaints(tracking_id);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON public.complaints(status);
CREATE INDEX IF NOT EXISTS idx_complaints_created_at ON public.complaints(created_at DESC);

-- 3. Create admin_users table for authorized administrators
CREATE TABLE IF NOT EXISTS public.admin_users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 4. Helper function: is_complaint_admin()
CREATE OR REPLACE FUNCTION public.is_complaint_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = auth.uid()
  );
END;
$$;

-- 5. Helper function: get_complaint_stats()
CREATE OR REPLACE FUNCTION public.get_complaint_stats()
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  result JSON;
BEGIN
  SELECT json_build_object(
    'total', count(*),
    'under_review', count(*) FILTER (WHERE status = 'Under Review'),
    'in_progress', count(*) FILTER (WHERE status = 'In Progress'),
    'resolved', count(*) FILTER (WHERE status = 'Resolved')
  ) INTO result
  FROM public.complaints;
  
  RETURN result;
END;
$$;

-- 6. Helper function: get_complaint_by_tracking_id(p_tracking_id)
CREATE OR REPLACE FUNCTION public.get_complaint_by_tracking_id(p_tracking_id TEXT)
RETURNS TABLE (
  id UUID,
  tracking_id TEXT,
  category TEXT,
  area TEXT,
  address TEXT,
  description TEXT,
  severity TEXT,
  status TEXT,
  location TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  RETURN QUERY
  SELECT 
    c.id,
    c.tracking_id,
    c.category,
    c.area,
    c.address,
    c.description,
    c.severity,
    c.status,
    c.location,
    c.created_at
  FROM public.complaints c
  WHERE UPPER(c.tracking_id) = UPPER(p_tracking_id)
  LIMIT 1;
END;
$$;

-- 7. Helper function: submit_public_complaint(...)
CREATE OR REPLACE FUNCTION public.submit_public_complaint(
  p_tracking_id TEXT,
  p_name TEXT,
  p_phone TEXT,
  p_category TEXT,
  p_area TEXT,
  p_address TEXT,
  p_description TEXT,
  p_severity TEXT,
  p_location TEXT DEFAULT '',
  p_photo_path TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_tracking_id TEXT;
BEGIN
  INSERT INTO public.complaints (
    tracking_id,
    name,
    phone,
    category,
    area,
    address,
    description,
    severity,
    status,
    location,
    photo_path
  ) VALUES (
    p_tracking_id,
    p_name,
    p_phone,
    p_category,
    p_area,
    p_address,
    p_description,
    COALESCE(p_severity, 'Normal'),
    'Submitted',
    COALESCE(p_location, ''),
    p_photo_path
  ) RETURNING tracking_id INTO v_tracking_id;

  RETURN v_tracking_id;
END;
$$;

-- 8. Row Level Security (RLS)
ALTER TABLE public.complaints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

-- Reset policies to avoid duplicate errors
DROP POLICY IF EXISTS "Public insert complaints" ON public.complaints;
DROP POLICY IF EXISTS "Admins view all complaints" ON public.complaints;
DROP POLICY IF EXISTS "Admins update complaints" ON public.complaints;
DROP POLICY IF EXISTS "Admins view admin_users" ON public.admin_users;

-- Complaints policies
CREATE POLICY "Public insert complaints"
  ON public.complaints FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "Admins view all complaints"
  ON public.complaints FOR SELECT
  TO authenticated
  USING (public.is_complaint_admin());

CREATE POLICY "Admins update complaints"
  ON public.complaints FOR UPDATE
  TO authenticated
  USING (public.is_complaint_admin())
  WITH CHECK (public.is_complaint_admin());

-- Admin_users policies
CREATE POLICY "Admins view admin_users"
  ON public.admin_users FOR SELECT
  TO authenticated
  USING (public.is_complaint_admin());

-- 9. Storage Bucket setup for complaint photos
INSERT INTO storage.buckets (id, name, public)
VALUES ('complaint-photos', 'complaint-photos', true)
ON CONFLICT (id) DO NOTHING;

-- Storage policies
DROP POLICY IF EXISTS "Allow public uploads to complaint-photos" ON storage.objects;
DROP POLICY IF EXISTS "Allow public reads of complaint-photos" ON storage.objects;

CREATE POLICY "Allow public uploads to complaint-photos"
  ON storage.objects FOR INSERT
  TO anon, authenticated
  WITH CHECK (bucket_id = 'complaint-photos');

CREATE POLICY "Allow public reads of complaint-photos"
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'complaint-photos');

-- ====================================================================
-- How to make a user an Admin:
-- 1. In Supabase Dashboard -> Authentication -> Users -> Add User (e.g. admin@vikasjan.gov / password)
-- 2. Copy their User UID
-- 3. Run:
--    INSERT INTO public.admin_users (user_id, email)
--    VALUES ('<USER-UID-HERE>', 'admin@vikasjan.gov');
-- ====================================================================
