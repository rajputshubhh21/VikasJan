# Supabase setup

1. Create a Supabase project and open **SQL Editor**.
2. Run the complete contents of `supabase-setup.sql` (authoritative hardened schema). This creates the `complaints` table (with optional `user_id` ownership), row-level security rules, RPC functions, private photo bucket, and reloads the REST schema cache. Government users are individually authorized through `public.complaint_admins`.
   - If you already ran an older version of `supabase-setup.sql`, run `supabase-auth-migration.sql` instead to add `user_id` ownership and citizen RLS policies safely without recreating tables.
   - Note: `schema.sql` is an older conflicting script (`admin_users`, public photo bucket) — prefer `supabase-setup.sql`.
3. Run `supabase-government-access.sql` in the SQL Editor. It removes the previous shared access-ID endpoint and configures the government authorization policy.
4. In **Authentication → Users**, create a user for `shubhrajput2108@gmail.com`. Copy that user's UUID and authorize the account:

   ```sql
   insert into public.complaint_admins (user_id)
   values ('AUTH_USER_UUID')
   on conflict (user_id) do nothing;
   ```

   The separate `government.html` page sends a one-time email sign-in code to that fixed address. The account must exist in Supabase and be listed in `complaint_admins` to view complaints.
5. In **Project Settings → API**, copy the Project URL and the public publishable/anon key into `supabase-config.js`:

   ```js
   window.SUPABASE_URL = "https://YOUR-PROJECT.supabase.co";
   window.SUPABASE_ANON_KEY = "YOUR_PUBLISHABLE_KEY";
   ```

   The publishable/anon key is intended for browser use with the included database policies. Never put a service-role/secret key in this file.
6. Configure **Authentication → URL Configuration** in the Supabase Dashboard:
   - **Site URL**: e.g. `http://localhost:8000/vikasJan.html` (or your deployed URL)
   - **Redirect URLs**: add every origin/path where you run the app (used by email confirmation and password recovery links)
7. Serve this folder from a local web server (for example, run `py -m http.server 8000` in this folder and open `http://localhost:8000/vikasJan.html`) or deploy it to a static host. The government dashboard is a separate, unlinked page at `government.html`; share that URL only with officials.

## Routes & Auth Guards

| Route | Access | Notes |
| --- | --- | --- |
| `#home` | Public | Live complaint stats via `get_complaint_stats()` |
| `#report` | Public | Anonymous or signed-in submissions; links `user_id = auth.uid()` server-side |
| `#track` | Public | Lookup by tracking ID via `get_complaint_by_tracking_id()` |
| `#login` | Public | Sign in, create account, and password reset request |
| `#reset-password` | Protected | Active recovery session from Supabase email link |
| `#account` | Protected | Requires verified Supabase user (`auth.getUser()`); shows user profile and own complaints |
| `government.html` | Authorized Supabase account | Separate page, not linked from the public site; email OTP sign-in and Postgres RLS protect complaint access |

Government access is enforced by Supabase Auth, the `is_complaint_admin()` function, and Postgres Row Level Security. The portal only requests an email code for the configured official address and does not create new users.

## Notes

- `@supabase/supabase-js` is pinned to `2.120.1` in `vikasJan.html`. Consider adding a Subresource Integrity (`integrity` + `crossorigin`) hash or bundling it with a lockfile for production deployments.
- To receive a numeric code by email (instead of only a clickable link), add `{{ .Token }}` to **both** the Supabase **Magic Link** and **Confirm Signup** email templates under **Authentication → Emails → Templates** (the first OTP login uses Confirm Signup; subsequent logins use Magic Link).
- Avoid collecting sensitive information; for a production deployment, add abuse controls (such as CAPTCHA/rate limiting) to public submissions.
- If a request reports `PGRST202` for one of the RPC functions, run `supabase-setup.sql` (or `supabase-auth-migration.sql`) again in the SQL Editor and wait briefly for the REST schema cache to refresh.
