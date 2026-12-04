// First-party visitor counter for the owner's page. The two websites send a tiny "hit" when a page
// loads and a "ping" every minute while it stays open. No IP addresses or names are stored: a
// visitor is a one-day scrambled id, so the same person counts once per day per site.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SITES = { "reillys-tree-services.com": "tree", "reillys-lawn-care.com": "lawn" };
const TZ = "America/Chicago";
const KEEP_DAYS = 90;
const LIVE_MS = 150_000; // "on the site right now" = seen in the last 2.5 minutes

let FILE = null, SALT = crypto.randomBytes(16).toString("hex");
let data = { days: {} };           // days[date][site] = { views, ids:[], visitors, pages:{}, sources:{}, devices:{} }
const live = new Map();             // id+site -> { site, page, source, device, first, last }
let dirty = false, lastHits = new Map();

function init(dir) {
  try {
    FILE = path.join(dir, "visitors.json");
    const saltFile = path.join(dir, "visitors-salt.txt");
    try { SALT = fs.readFileSync(saltFile, "utf8").trim() || SALT; } catch { try { fs.writeFileSync(saltFile, SALT, { mode: 0o600 }); } catch { /* keep in memory */ } }
    try { const d = JSON.parse(fs.readFileSync(FILE, "utf8")); if (d && d.days) data = d; } catch { /* first run */ }
  } catch (e) { console.error("visitors: storage not available", e.message); }
  setInterval(save, 60_000).unref();
}
function save() {
  if (!dirty || !FILE) return;
  dirty = false;
  try { const tmp = FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, FILE); }
  catch (e) { console.error("visitors: save failed", e.message); }
}
const today = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ }); // YYYY-MM-DD
const siteOf = (origin) => { try { return SITES[new URL(origin).hostname.replace(/^www\./, "")] || null; } catch { return null; } };
const clean = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f<>"]/g, "").trim().slice(0, n) : "");
function sourceOf(ref, site) {
  let h = ""; try { h = new URL(ref).hostname.replace(/^www\./, "").toLowerCase(); } catch { return "Direct / typed in"; }
  if (!h || SITES[h] === site) return null; // moving around inside the same site
  if (SITES[h]) return h === "reillys-tree-services.com" ? "Your tree site" : "Your lawn site";
  if (/google\./.test(h)) return "Google";
  if (/facebook\.|fb\.|instagram\./.test(h)) return h.includes("instagram") ? "Instagram" : "Facebook";
  if (/bing\./.test(h)) return "Bing"; if (/yahoo\./.test(h)) return "Yahoo"; if (/duckduckgo\./.test(h)) return "DuckDuckGo";
  if (/nextdoor\./.test(h)) return "Nextdoor"; if (/yelp\./.test(h)) return "Yelp"; if (/thumbtack\./.test(h)) return "Thumbtack";
  if (/craigslist\./.test(h)) return "Craigslist"; if (/chatgpt\.|openai\./.test(h)) return "ChatGPT";
  return h.slice(0, 40);
}
function bump(o, k) { if (!k) return; if (o[k] === undefined && Object.keys(o).length >= 200) return; o[k] = (o[k] || 0) + 1; }

// Returns the site name when the hit was accepted, else null.
function hit(origin, ip, ua, body) {
  const site = siteOf(origin);
  if (!site || !body || typeof body !== "object") return null;
  ua = String(ua || "");
  if (!ua || /bot|crawl|spider|slurp|preview|headless|lighthouse|pingdom|monitor/i.test(ua)) return null;
  let page = clean(body.p, 120) || "/";
  if (!page.startsWith("/") || page.startsWith("/crew")) return null;
  const now = Date.now(), day = today(now);
  const id = crypto.createHash("sha256").update(SALT + "|" + day + "|" + ip + "|" + ua).digest("hex").slice(0, 16);
  // simple flood guard: at most 60 hits a minute from one visitor
  const lh = lastHits.get(id) || { n: 0, t: now };
  if (now - lh.t > 60_000) { lh.n = 0; lh.t = now; }
  if (++lh.n > 60) return null;
  lastHits.set(id, lh);
  if (lastHits.size > 5000) lastHits = new Map();

  const device = /Mobi|Android|iPhone|iPod/i.test(ua) ? "Phone" : /iPad|Tablet/i.test(ua) ? "Tablet" : "Computer";
  const src = sourceOf(clean(body.r, 300), site);
  const key = id + site, cur = live.get(key);
  live.set(key, { site, page, device, source: (cur && cur.source) || src || "Direct / typed in", first: cur ? cur.first : now, last: now });
  if (live.size > 2000) for (const [k, v] of live) if (now - v.last > LIVE_MS) live.delete(k);

  if (body.t === "ping") return site; // still here: keeps them "live", not a new page view
  const d = data.days[day] || (data.days[day] = {});
  const s = d[site] || (d[site] = { views: 0, visitors: 0, ids: [], pages: {}, sources: {}, devices: {} });
  s.views++; bump(s.pages, page);
  if (!s.ids.includes(id)) { if (s.ids.length < 20000) s.ids.push(id); s.visitors++; bump(s.devices, device); bump(s.sources, src || "Direct / typed in"); }
  // tidy up: only today keeps its id list, and old days fall off
  const keys = Object.keys(data.days).sort();
  for (const k of keys) { if (k !== day) for (const st of Object.values(data.days[k])) if (st.ids && st.ids.length) st.ids = []; }
  while (keys.length > KEEP_DAYS) delete data.days[keys.shift()];
  dirty = true;
  return site;
}

function summary() {
  const now = Date.now(), day = today(now);
  const liveNow = [...live.values()].filter((v) => now - v.last <= LIVE_MS)
    .sort((a, b) => b.last - a.last).slice(0, 50)
    .map((v) => ({ site: v.site, page: v.page, source: v.source, device: v.device, minutes: Math.max(0, Math.round((now - v.first) / 60000)) }));
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const k = today(now - i * 86400_000), d = data.days[k] || {};
    const pick = (s) => ({ views: (d[s] && d[s].views) || 0, visitors: (d[s] && d[s].visitors) || 0 });
    days.push({ date: k, tree: pick("tree"), lawn: pick("lawn") });
  }
  const week = { tree: { views: 0, visitors: 0, pages: {}, sources: {}, devices: {} }, lawn: { views: 0, visitors: 0, pages: {}, sources: {}, devices: {} } };
  for (let i = 0; i < 7; i++) {
    const d = data.days[today(now - i * 86400_000)] || {};
    for (const s of ["tree", "lawn"]) {
      if (!d[s]) continue;
      week[s].views += d[s].views; week[s].visitors += d[s].visitors;
      for (const f of ["pages", "sources", "devices"]) for (const [k, n] of Object.entries(d[s][f] || {})) week[s][f][k] = (week[s][f][k] || 0) + n;
    }
  }
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
  for (const s of ["tree", "lawn"]) { week[s].pages = top(week[s].pages, 8); week[s].sources = top(week[s].sources, 8); week[s].devices = top(week[s].devices, 3); }
  const first = Object.keys(data.days).sort()[0] || null;
  return { live: liveNow, today: days[days.length - 1], days, week, since: first, now: day };
}

module.exports = { init, hit, summary, save, siteOf };
