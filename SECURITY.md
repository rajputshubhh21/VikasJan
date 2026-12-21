# VikasJan Security Protection Guide

This project uses the following security layers to protect against common web attacks (XSS, SQL injection, spam/DoS, unauthorized access, and malicious file uploads):

## 1. Database Security (`supabase-security-hardening.sql`)
Run [supabase-security-hardening.sql](supabase-security-hardening.sql) in **Supabase Dashboard → SQL Editor** to enable:
- **Row Level Security (RLS)** on `complaints`, `complaint_updates`, and `security_audit_logs`.
- **Input length constraints** to block oversized payload/DoS attacks.
- **Anti-spam rate limiting trigger** (max 5 complaints per user every 10 minutes).
- **Private audit log table** (`security_audit_logs`) blocked from public read/write.

## 2. Existing App-Level Protections
- **XSS Prevention**: All user-generated text is rendered through `escapeHtml()`.
- **File Upload Validation**: Only `JPEG`, `PNG`, and `WebP` images up to `5 MB` are accepted; uploads are mandatory for both citizen complaints and government work updates.
- **SQL Injection Prevention**: Uses parameterized Supabase client queries and RPC calls (no raw SQL concatenation).

## 3. Recommended Hosting & Supabase Settings
- Always serve the app over **HTTPS**.
- Keep the `complaint-photos` storage bucket **Private** (signed URLs only).
- Enable **Email Verification** and **CAPTCHA (Turnstile/hCaptcha)** in Supabase Auth settings if opening to the public.
- Never put the Supabase `service_role` key in any frontend JavaScript file (only the `anon` public key should be in `supabase-config.js`).
