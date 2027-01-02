-- ====================================================================
-- VikasJan | AI Validation & Duplicate Detection Migration
-- Run this in Supabase Dashboard -> SQL Editor -> New query
-- Matches public.complaints (location stored as "lat, lng" TEXT)
-- ====================================================================

-- 1. Add report_count column to track merged duplicate reports
ALTER TABLE public.complaints
ADD COLUMN IF NOT EXISTS report_count INT NOT NULL DEFAULT 1;

-- Ensure existing rows have at least 1
UPDATE public.complaints
SET report_count = 1
WHERE report_count IS NULL;

-- 2. RPC: get_nearby_complaints(target_lat, target_lng, radius_meters DEFAULT 100)
--    Uses the Haversine formula to return open/pending complaints within radius_meters.
CREATE OR REPLACE FUNCTION public.get_nearby_complaints(
  target_lat DOUBLE PRECISION,
  target_lng DOUBLE PRECISION,
  radius_meters DOUBLE PRECISION DEFAULT 100
)
RETURNS TABLE (
  id UUID,
  tracking_id TEXT,
  category TEXT,
  area TEXT,
  address TEXT,
  description TEXT,
  severity TEXT,
  status TEXT,
  report_count INT,
  distance_meters DOUBLE PRECISION,
  created_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH parsed AS (
    SELECT
      c.id,
      c.tracking_id,
      c.category,
      c.area,
      c.address,
      c.description,
      c.severity,
      c.status,
      c.report_count,
      c.created_at,
      NULLIF(trim(split_part(c.location, ',', 1)), '') AS lat_str,
      NULLIF(trim(split_part(c.location, ',', 2)), '') AS lng_str
    FROM public.complaints c
    WHERE c.status IN ('Submitted', 'Under Review', 'In Progress')
      AND c.location IS NOT NULL
      AND c.location LIKE '%,%'
  ),
  valid_coords AS (
    SELECT
      p.*,
      p.lat_str::DOUBLE PRECISION AS lat,
      p.lng_str::DOUBLE PRECISION AS lng
    FROM parsed p
    WHERE p.lat_str ~ '^-?\d+(\.\d+)?$'
      AND p.lng_str ~ '^-?\d+(\.\d+)?$'
  ),
  with_dist AS (
    SELECT
      v.id,
      v.tracking_id,
      v.category,
      v.area,
      v.address,
      v.description,
      v.severity,
      v.status,
      v.report_count,
      v.created_at,
      (
        6371000.0 * 2.0 * ASIN(
          SQRT(
            LEAST(
              1.0,
              POWER(SIN(RADIANS(v.lat - target_lat) / 2.0), 2) +
              COS(RADIANS(target_lat)) *
              COS(RADIANS(v.lat)) *
              POWER(SIN(RADIANS(v.lng - target_lng) / 2.0), 2)
            )
          )
        )
      ) AS distance_meters
    FROM valid_coords v
  )
  SELECT
    d.id,
    d.tracking_id,
    d.category,
    d.area,
    d.address,
    d.description,
    d.severity,
    d.status,
    d.report_count,
    ROUND(d.distance_meters::NUMERIC, 1)::DOUBLE PRECISION AS distance_meters,
    d.created_at
  FROM with_dist d
  WHERE d.distance_meters <= radius_meters
  ORDER BY d.distance_meters ASC, d.created_at DESC
  LIMIT 20;
$$;

-- 3. SECURITY DEFINER RPC: increment_complaint_report(complaint_id)
--    Increments report_count when AI detects a duplicate and merges it.
CREATE OR REPLACE FUNCTION public.increment_complaint_report(
  complaint_id UUID
)
RETURNS TABLE (
  id UUID,
  tracking_id TEXT,
  report_count INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.complaints c
  SET
    report_count = COALESCE(c.report_count, 1) + 1,
    updated_at = now()
  WHERE c.id = complaint_id
  RETURNING c.id, c.tracking_id, c.report_count;
END;
$$;

-- Grant execute permissions
GRANT EXECUTE ON FUNCTION public.get_nearby_complaints(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.increment_complaint_report(UUID) TO anon, authenticated, service_role;
