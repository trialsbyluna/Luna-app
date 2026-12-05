# Apps Script backend (Code.gs)

This is a copy of the script that runs inside the Luna Google Sheet
(Extensions → Apps Script). Vercel does not run this file; it is kept
here so the latest version is always on hand.

To update the live script:

1. Copy everything in `Code.gs`.
2. In Apps Script, select all in Code.gs and paste over it.
3. On line 9, replace `PASTE_YOUR_REAL_SECRET_HERE` with the real secret
   (the same value as `LUNA_SHEETS_SECRET` in Vercel). Never commit the
   real secret here: this repository is public.
4. Save, then Deploy → Manage deployments → pencil icon →
   Version: New version → Deploy.
