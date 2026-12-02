# Instant estimate API

Small Node server that looks at customer tree photos with AI and returns a price.
Runs on Render as its own **Web Service** (separate from the static website).

- **Change prices:** edit `pricing.js` and commit. Render redeploys in about a minute.
- **Settings (Render → reillys-estimate-api → Environment):**
  - `ANTHROPIC_API_KEY` — required. From console.anthropic.com → API Keys.
  - `ALLOWED_ORIGINS` — optional. Sites allowed to use the API (defaults to the live site and the onrender.com test site).
  - `DAILY_LIMIT` — optional. Max estimates per day (default 300) to cap AI costs.
- **Check it's running:** open https://reillys-estimate-api.onrender.com/health

## QuickBooks estimates

Every instant quote also creates an **estimate** in QuickBooks Online (customer added if new). If the customer gave an email address, QuickBooks emails it to them automatically (from the owner's own QuickBooks, with the business's branding) — no review step. If no email was given, it's left as a draft in QuickBooks for the owner to send. Each estimate carries the note "Preliminary estimate from photo. Final price confirmed on site before any work starts." (change it in `quickbooks.js`, `MEMO`).

- **Settings (Render → reillys-estimate-api → Environment):** `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET` (from developer.intuit.com → your app → Keys and credentials), `QBO_ENV` (`sandbox` or `production`), `QBO_REALM_ID` (your QuickBooks Company ID; the site will only connect to that company).
- **Disk:** add a small disk mounted at `/var/data` so the QuickBooks connection survives restarts.
- **Redirect URI to enter in the Intuit app:** `https://reillys-estimate-api.onrender.com/qbo/callback`
- **Connect (one time):** open `https://reillys-estimate-api.onrender.com/qbo/connect`, sign in to QuickBooks and approve.
- **Check it:** `https://reillys-estimate-api.onrender.com/qbo/status`
