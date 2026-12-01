# Instant estimate API

Small Node server that looks at customer tree photos with AI and returns a price.
Runs on Render as its own **Web Service** (separate from the static website).

- **Change prices:** edit `pricing.js` and commit. Render redeploys in about a minute.
- **Settings (Render → reillys-estimate-api → Environment):**
  - `ANTHROPIC_API_KEY` — required. From console.anthropic.com → API Keys.
  - `ALLOWED_ORIGINS` — optional. Sites allowed to use the API (defaults to the live site and the onrender.com test site).
  - `DAILY_LIMIT` — optional. Max estimates per day (default 300) to cap AI costs.
- **Check it's running:** open https://reillys-estimate-api.onrender.com/health
