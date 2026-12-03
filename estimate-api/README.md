# Instant estimate API

Small Node server that looks at customer tree photos with AI and returns a price.
Runs on Render as its own **Web Service** (separate from the static website).

- **Change prices:** edit `pricing.js` and commit. Render redeploys in about a minute. Tree removal prices are under `removal`, tree trimming prices under `trimming`.
- **Settings (Render → reillys-estimate-api → Environment):**
  - `ANTHROPIC_API_KEY` — required. From console.anthropic.com → API Keys.
  - `ALLOWED_ORIGINS` — optional. Sites allowed to use the API (defaults to the live site and the onrender.com test site).
  - `DAILY_LIMIT` — optional. Max estimates per day (default 300) to cap AI costs.
- **Check it's running:** open https://reillys-estimate-api.onrender.com/health

## Emailing the estimate to the customer

Every instant quote can be emailed straight to the customer (with a bcc copy to the owner), using SendGrid's free plan — no QuickBooks needed. If the customer didn't give an email, the owner still gets a notification with their name, phone and address so nothing is missed.

- **One-time setup at sendgrid.com (free):**
  1. Sign up at sendgrid.com.
  2. Settings → Sender Authentication → **Verify a Single Sender** → use `reillys.tree.services@gmail.com` (or whichever address should show as the "from"). SendGrid emails that inbox a confirmation link — click it.
  3. Settings → API Keys → Create API Key → pick "Restricted Access" and turn on **Mail Send** → copy the key (shown once).
- **Settings (Render → reillys-estimate-api → Environment):**
  - `SENDGRID_API_KEY` — the key from step 3 above.
  - `MAIL_FROM` — the exact address verified in step 2, e.g. `reillys.tree.services@gmail.com`.
  - `MAIL_FROM_NAME` — optional, defaults to "Reilly's Tree Service".
  - `OWNER_EMAIL` — optional, where the owner's copy goes. Defaults to `MAIL_FROM`.
- Each estimate email carries the note "Preliminary estimate from photo. Final price confirmed on site before any work starts." (shared with the QuickBooks note below; change it in `quickbooks.js`, `MEMO`).
- This works independently of QuickBooks — turn one on, the other, or both.

## QuickBooks estimates

Every instant quote also creates an **estimate** in QuickBooks Online (customer added if new). If the customer gave an email address, QuickBooks emails it to them automatically (from the owner's own QuickBooks, with the business's branding) — no review step. If no email was given, it's left as a draft in QuickBooks for the owner to send. Each estimate carries the note "Preliminary estimate from photo. Final price confirmed on site before any work starts." (change it in `quickbooks.js`, `MEMO`).

- **Settings (Render → reillys-estimate-api → Environment):** `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET` (from developer.intuit.com → your app → Keys and credentials), `QBO_ENV` (`sandbox` or `production`), `QBO_REALM_ID` (your QuickBooks Company ID; the site will only connect to that company).
- **Disk:** add a small disk mounted at `/var/data` so the QuickBooks connection survives restarts.
- **Redirect URI to enter in the Intuit app:** `https://reillys-estimate-api.onrender.com/qbo/callback`
- **Connect (one time):** open `https://reillys-estimate-api.onrender.com/qbo/connect`, sign in to QuickBooks and approve.
- **Check it:** `https://reillys-estimate-api.onrender.com/qbo/status`
