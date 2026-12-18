// Reilly's Tree Service — instant AI tree estimate API.
// Runs on Render as a web service. No npm packages needed (Node 18+).
//
// Environment variables (set in the Render dashboard, never in code):
//   ANTHROPIC_API_KEY   required — your Anthropic API key
//   ALLOWED_ORIGINS     comma-separated sites allowed to call this API
//                       (default: the live site and the onrender.com test address)
//   ANTHROPIC_MODEL     optional — defaults to claude-sonnet-5-5
//   DAILY_LIMIT         optional — max estimates per day across all visitors (default 300)
//   QBO_*               optional — QuickBooks connection, see quickbooks.js

const http = require("http");
const { priceEstimate, PRICES } = require("./pricing");
const qbo = require("./quickbooks");
const mailer = require("./email");
const crew = require("./crew");
const visitors = require("./visitors");
visitors.init(crew.dataDir);

const PORT = process.env.PORT || 10000;
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 300);
const PER_IP_PER_HOUR = 8;
const MAX_PHOTOS = 3;
const MAX_PHOTO_BYTES = 2_500_000; // base64 length per photo (~1.8 MB image)
const ORIGINS = (process.env.ALLOWED_ORIGINS ||
  "https://www.reillys-tree-services.com,https://reillys-tree-services.com,https://reillys-tree-service.onrender.com")
  .split(",").map((s) => s.trim()).filter(Boolean)
  .concat(["https://www.reillys-lawn-care.com", "https://reillys-lawn-care.com", "https://reillys-lawn-care.onrender.com"]);

// Lawn care online booking (reillys-lawn-care.com). Prices per mow by lot size.
const LAWN_LOTS = {
  half: { label: "Up to 1/2 acre", price: 65 },
  acre: { label: "1/2 to 1 acre", price: 95 },
  big: { label: "Over 1 acre", price: null }, // custom quote
};
const LAWN_FREQ = { weekly: "Weekly", biweekly: "Every 2 weeks", once: "One-time cut" };

const ipHits = new Map();
let day = new Date().toDateString();
let dayCount = 0;

function limited(ip) {
  const today = new Date().toDateString();
  if (today !== day) { day = today; dayCount = 0; ipHits.clear(); }
  if (dayCount >= DAILY_LIMIT) return true;
  const now = Date.now();
  const hits = (ipHits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (hits.length >= PER_IP_PER_HOUR) return true;
  hits.push(now); ipHits.set(ip, hits); dayCount++;
  return false;
}

const WORK = {
  removal: { doing: "removing one tree", wants: "wants removed" },
  trimming: { doing: "trimming one tree", wants: "wants trimmed" },
};

const prompt = (service) => `You are helping a tree service in Nashville, Tennessee give a rough price for ${WORK[service].doing} from a customer's photos.

Look at the photo(s) and estimate the tree that the customer most likely ${WORK[service].wants} (the most prominent tree). Use anything in the frame for scale: a one-story house wall is about 10-12 ft to the gutter, a two-story house about 20-25 ft, a door about 7 ft, a person about 5.5-6 ft, a car about 5 ft tall, a privacy fence about 6 ft.

The customer's notes may mention power lines, access or condition; use them for those facts only. Base the height and trunk size on what you can see in the photos, not on numbers the customer states.

Answer by calling the report_tree tool with these fields:
{
  "is_tree": boolean,                // false if no tree is clearly visible
  "height_ft": number,               // best estimate of total height in feet
  "height_range_ft": [number, number],
  "trunk_diameter_in": number,       // diameter at chest height, in inches
  "species_guess": string,           // e.g. "oak", "maple", "pine", "unknown"
  "near_structure": boolean,         // ${service === "trimming" ? "limbs hang over or touch a house, garage, shed, deck or fence" : "could hit a house, garage, shed, deck or fence if it fell"}
  "power_lines": boolean,            // limbs touching or near overhead wires
  "limited_access": boolean,         // appears to be in a backyard or fenced area with no room for a truck
  "dead_or_hazard": boolean,         // ${service === "trimming" ? "many dead, broken or hanging limbs" : "dead, mostly bare, cracked, rotten, or leaning noticeably"}
  "confidence": "high" | "medium" | "low",  // low if the photo is too close, dark, blurry or has nothing for scale
  "summary": string                  // one friendly sentence describing what you see, for the customer
}`;

async function analyze(photos, notes, service) {
  const content = [];
  for (const p of photos) {
    const m = /^data:(image\/(jpeg|png|webp));base64,(.+)$/.exec(p);
    if (!m) throw new Error("bad_photo");
    content.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[3] } });
  }
  content.push({ type: "text", text: prompt(service) + (notes ? `\n\nCustomer notes: """${notes.slice(0, 500)}"""` : "") });

  const res = await fetch((process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com") + "/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4000,
      tools: [TREE_TOOL],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content }],
    }),
  });
  if (!res.ok) {
    console.error("anthropic error", res.status, (await res.text()).slice(0, 300));
    throw new Error("ai_error");
  }
  const data = await res.json();
  // Preferred: the structured tool answer. Fallback: JSON written as plain text.
  const tool = (data.content || []).find((c) => c.type === "tool_use" && c.name === TREE_TOOL.name);
  if (tool && tool.input && typeof tool.input === "object") return tool.input;
  const text = (data.content || []).map((c) => c.text || "").join("");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    console.error("ai reply had no JSON", data.stop_reason, JSON.stringify(data.content || []).slice(0, 400));
    throw new Error("ai_bad_reply");
  }
  return JSON.parse(text.slice(start, end + 1));
}

// Forces the AI to answer in a fixed shape so the reply can always be read.
const TREE_TOOL = {
  name: "report_tree",
  description: "Report the measurements of the tree the customer wants removed or trimmed.",
  input_schema: {
    type: "object",
    properties: {
      is_tree: { type: "boolean", description: "false if no tree is clearly visible" },
      height_ft: { type: "number", description: "best estimate of total height in feet" },
      height_range_ft: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
      trunk_diameter_in: { type: "number", description: "diameter at chest height, in inches" },
      species_guess: { type: "string", description: 'e.g. "oak", "maple", "pine", "unknown"' },
      near_structure: { type: "boolean", description: "could hit a house, garage, shed, deck or fence if it fell" },
      power_lines: { type: "boolean", description: "limbs touching or near overhead wires" },
      limited_access: { type: "boolean", description: "in a backyard or fenced area with no room for a truck" },
      dead_or_hazard: { type: "boolean", description: "dead, mostly bare, cracked, rotten, or leaning noticeably" },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
      summary: { type: "string", description: "one friendly sentence describing what you see, for the customer" },
    },
    required: ["is_tree", "height_ft", "trunk_diameter_in", "near_structure", "power_lines", "limited_access", "dead_or_hazard", "confidence", "summary"],
  },
};

function send(res, status, obj, origin) {
  const headers = { "content-type": "application/json" };
  if (origin && ORIGINS.includes(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["vary"] = "Origin";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (req.method === "OPTIONS") {
    res.writeHead(204, ORIGINS.includes(origin) ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
      "access-control-allow-headers": "content-type, authorization, x-import-token",
      "access-control-max-age": "86400",
      "vary": "Origin",
    } : {});
    return res.end();
  }
  // Visitor counter: both websites post a tiny "hit" here. Sent as plain text so no pre-check is needed.
  if (req.method === "POST" && req.url === "/v/hit") {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
    req.on("end", () => {
      let body = null; try { body = JSON.parse(raw); } catch { /* ignore junk */ }
      const vip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
      const ok = body && visitors.hit(origin, vip, req.headers["user-agent"], body);
      res.writeHead(204, ok ? { "access-control-allow-origin": origin, "vary": "Origin", "cache-control": "no-store" } : { "cache-control": "no-store" });
      res.end();
    });
    return;
  }
  if (req.method === "GET" && (req.url === "/" || req.url === "/health")) {
    return send(res, 200, { ok: true, prices: PRICES }, origin);
  }
  if (req.method === "GET" && req.url.startsWith("/qbo/")) {
    try { if (await qbo.handle(req, res)) return; } catch (e) { console.error("qbo page failed", e.message); }
    if (res.headersSent) return;
  }
  // Private crew job-photo app (see crew.js). Only the website itself may call it.
  if (req.url.startsWith("/crew/")) {
    if (origin && !ORIGINS.includes(origin)) return send(res, 403, { error: "forbidden" }, origin);
    try {
      const notify = mailer.configured() ? mailer.sendCrewNotice : null;
      if (await crew.handle(req, res, origin, send, notify, { receivables: qbo.receivables, visitors: visitors.summary })) return;
    } catch (e) {
      console.error("crew failed", e.message);
      if (!res.headersSent) return send(res, 500, { error: "server_error" }, origin);
      return;
    }
  }
  // Lawn care booking request from reillys-lawn-care.com (sent as text/plain JSON, no pre-check needed).
  if (req.method === "POST" && req.url === "/lawn/book") {
    if (!ORIGINS.includes(origin)) return send(res, 403, { error: "forbidden" }, origin);
    let raw = "";
    for await (const c of req) { raw += c; if (raw.length > 8000) return send(res, 413, { error: "too_big" }, origin); }
    let b; try { b = JSON.parse(raw); } catch { return send(res, 400, { error: "bad_request" }, origin); }
    const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
    const lot = LAWN_LOTS[b.lot] ? b.lot : "";
    const freq = LAWN_FREQ[b.freq] ? b.freq : "";
    const bk = {
      name: str(b.name, 100), phone: str(b.phone, 30), email: str(b.email, 100), address: str(b.address, 300),
      lot, lotLabel: lot ? LAWN_LOTS[lot].label : "", price: lot ? LAWN_LOTS[lot].price : null,
      freq, freqLabel: freq ? LAWN_FREQ[freq] : "",
      property: str(b.property, 40), start: str(b.start, 40),
      extras: Array.isArray(b.extras) ? b.extras.filter((x) => typeof x === "string").map((x) => x.slice(0, 60)).slice(0, 10) : [],
      notes: str(b.notes, 800),
    };
    if (bk.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(bk.email)) bk.email = "";
    if (!bk.name || !bk.phone || !bk.address || !lot || !freq) return send(res, 400, { error: "missing" }, origin);
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
    if (limited(ip)) return send(res, 429, { error: "busy" }, origin);
    if (!mailer.configured()) return send(res, 503, { error: "not_configured" }, origin);
    try {
      await mailer.sendLawnBooking(bk);
    } catch (e) {
      console.error("lawn booking mail failed", e.message);
      return send(res, 502, { error: "mail_failed" }, origin);
    }
    try {
      crew.logEstimate({ customer: bk.name, phone: bk.phone, email: bk.email, address: bk.address,
        job: `Lawn mowing - ${bk.freqLabel}, ${bk.lotLabel}` + (bk.extras.length ? ` + ${bk.extras.join(", ")}` : ""),
        amount: bk.price || 0, status: "new", notes: "Lawn care website booking. " + bk.notes });
    } catch (e) { console.error("lawn booking log failed", e.message); }
    console.log("lawn booking", JSON.stringify({ lot, freq, extras: bk.extras.length }));
    return send(res, 200, { ok: true }, origin);
  }
  if (req.method !== "POST" || req.url !== "/api/estimate") return send(res, 404, { error: "not_found" }, origin);
  if (!ORIGINS.includes(origin)) return send(res, 403, { error: "forbidden" }, origin);

  let body = "";
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_PHOTOS * MAX_PHOTO_BYTES + 20_000) return send(res, 413, { error: "too_big" }, origin);
    body += chunk;
  }

  let input;
  try { input = JSON.parse(body); } catch { return send(res, 400, { error: "bad_request" }, origin); }
  const photos = Array.isArray(input.photos) ? input.photos.slice(0, MAX_PHOTOS) : [];
  if (!photos.length || photos.some((p) => typeof p !== "string" || p.length > MAX_PHOTO_BYTES)) {
    return send(res, 400, { error: "bad_photo" }, origin);
  }

  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  if (limited(ip)) return send(res, 429, { error: "busy" }, origin);
  if (!process.env.ANTHROPIC_API_KEY) return send(res, 503, { error: "not_configured" }, origin);

  try {
    const service = input.service === "trimming" ? "trimming" : "removal";
    const ai = await analyze(photos, typeof input.notes === "string" ? input.notes : "", service);
    const addr = input.contact && typeof input.contact.address === "string" ? input.contact.address : "";
    const price = priceEstimate(ai, { stump: !!input.stump, service, address: addr });
    // Email the customer their estimate (the owner gets a separate copy with the photos), and/or put it in QuickBooks
    // if that's connected. Neither ever blocks the customer from seeing their price.
    const c = input.contact && typeof input.contact === "object" ? input.contact : null;
    if (c) {
      const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
      const contact = { name: str(c.name, 100), phone: str(c.phone, 30), email: str(c.email, 100), address: str(c.address, 300) };
      if (contact.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact.email)) contact.email = "";
      const notes = typeof input.notes === "string" ? input.notes.slice(0, 500) : "";
      if (contact.name && price.ok) {
        if (qbo.configured() && service === "removal") { // QuickBooks drafts are set up for removal only
          qbo.createDraftEstimate(contact, ai, price, notes).catch((e) => console.error("qbo: draft estimate failed", e.message));
        }
        if (mailer.configured() && contact.email) {
          mailer.sendEstimateEmail(contact, ai, price, notes).catch((e) => console.error("mail: send failed", e.message));
        }
      }
      // Owner gets every lead by email, with the customer's photos attached.
      if (contact.name && mailer.configured()) {
        mailer.sendOwnerLead(contact, ai, price, notes, photos, service).catch((e) => console.error("mail: owner lead failed", e.message));
      }
      // Keep a copy in the owner's private estimate list (crew app, owner side only).
      if (contact.name) {
        const what = (service === "trimming" ? "Tree trimming" : "Tree removal") + (price.ok && price.includeStump ? " + stump grinding" : "")
          + (ai.height_ft ? `, about ${ai.height_ft} ft` : "") + (ai.species_guess ? ` ${ai.species_guess}` : "");
        crew.logEstimate({ customer: contact.name, phone: contact.phone, email: contact.email, address: contact.address,
          job: what, amount: price.ok ? price.total : 0, status: price.ok ? "sent" : "new",
          notes: (price.ok ? "Website instant estimate. " : "Website could not price this one; needs a visit. ") + notes });
      }
    }
    console.log("estimate", JSON.stringify({ service, h: ai.height_ft, d: ai.trunk_diameter_in, conf: ai.confidence, total: price.total, reason: price.reason }));
    return send(res, 200, {
      ok: true,
      tree: {
        height_ft: ai.height_ft,
        height_range_ft: ai.height_range_ft,
        trunk_diameter_in: ai.trunk_diameter_in,
        species_guess: ai.species_guess,
        summary: ai.summary,
        confidence: ai.confidence,
      },
      price,
    }, origin);
  } catch (e) {
    console.error("estimate failed", e.message);
    return send(res, 502, { error: e.message === "bad_photo" ? "bad_photo" : "ai_error" }, origin);
  }
});

server.listen(PORT, () => console.log(`estimate api on ${PORT}, model ${MODEL}`));

// Keep visitor counts across restarts and deploys.
process.on("SIGTERM", () => { try { visitors.save(); } catch { /* best effort */ } process.exit(0); });
