// Reilly's Tree Service — private crew job-photo app (API side).
// Techs sign in with the crew passcode, start a job, and add before / during / after photos.
// The owner signs in with the owner passcode and approves a job or flags it with a note.
// Nothing here is shown on the public website.
//
// Environment variables (Render -> reillys-estimate-api -> Environment):
//   CREW_SETUP_TOKEN   required to turn the app on. A one-time setup link carries this token;
//                      whoever opens it chooses the owner and crew passcodes.
//   CREW_DATA_DIR      optional; where jobs and photos are kept (default /var/data/crew).
//                      This must be on a Render disk, or everything is lost on each deploy.
//
// No npm packages needed.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const WANTED_DIR = process.env.CREW_DATA_DIR || "/var/data/crew";
const SETUP_TOKEN = (process.env.CREW_SETUP_TOKEN || "").trim();

// Use the storage disk when there is one. Without a disk the folder can't be written, so fall
// back to a temporary folder: the app still works, but everything is lost on the next deploy.
function pickDir() {
  try {
    fs.mkdirSync(WANTED_DIR, { recursive: true });
    fs.accessSync(WANTED_DIR, fs.constants.W_OK);
    return WANTED_DIR;
  } catch (e) {
    const tmp = path.join(require("os").tmpdir(), "reillys-crew");
    console.error(`crew: ${WANTED_DIR} is not writable (${e.code || e.message}); using temporary folder ${tmp}`);
    return tmp;
  }
}
const DIR = pickDir();
const TEMPORARY = DIR !== WANTED_DIR;
const AUTH_FILE = path.join(DIR, "auth.json");
const JOBS_FILE = path.join(DIR, "jobs.json");
const EST_FILE = path.join(DIR, "estimates.json");
const WO_FILE = path.join(DIR, "workorders.json");
const SET_FILE = path.join(DIR, "owner-settings.json");
// A truck-tracking share link the owner pastes in. Only tracking sites he uses are accepted.
function truckLink(v) {
  try {
    const u = new URL(str(v, 600));
    const h = u.hostname.toLowerCase();
    if (u.protocol !== "https:") return "";
    if (!/(^|\.)(brickhousesecurity\.com|wialon\.com|wialon\.us)$/.test(h)) return "";
    return u.href;
  } catch { return ""; }
}
const IMPORT_TOKEN = (process.env.CREW_IMPORT_TOKEN || "").trim();
const EST_STATUS = ["new", "sent", "won", "lost"];
const PHOTO_DIR = path.join(DIR, "photos");
const STAGES = ["before", "during", "after"];
const MAX_PHOTO_B64 = 4_000_000;      // ~3 MB image after the phone shrinks it
const MAX_PHOTOS_PER_STAGE = 20;
const SESSION_DAYS = 30;

let auth = null;   // { salt, owner, crew, secret }
let jobs = null;   // array
let ests = null;   // array of estimates the owner is tracking (owner only)
let saveError = "";

function load() {
  if (jobs) return;
  try { auth = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8")); } catch { auth = null; }
  try { jobs = JSON.parse(fs.readFileSync(JOBS_FILE, "utf8")); } catch { jobs = []; }
  if (!Array.isArray(jobs)) jobs = [];
  try { ests = JSON.parse(fs.readFileSync(EST_FILE, "utf8")); } catch { ests = []; }
  if (!Array.isArray(ests)) ests = [];
}
function writeJson(file, data) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
    saveError = "";
  } catch (e) { saveError = e.message; console.error("crew: save failed", e.message); throw e; }
}
const saveJobs = () => writeJson(JOBS_FILE, jobs);
const saveEsts = () => writeJson(EST_FILE, ests);

// True when the data folder sits on its own mounted disk (so it survives deploys).
function persistent() {
  if (TEMPORARY) return false;
  try {
    let p = DIR;
    while (!fs.existsSync(p)) p = path.dirname(p);
    return fs.statSync(p).dev !== fs.statSync("/").dev;
  } catch { return false; }
}

const hash = (pass, salt) => crypto.scryptSync(String(pass), salt, 32).toString("hex");
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", auth.secret).update(body).digest("base64url");
  return body + "." + mac;
}
function verify(token) {
  if (!auth || typeof token !== "string") return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const good = crypto.createHmac("sha256", auth.secret).update(body).digest("base64url");
  if (!same(mac, good)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

// Slow down passcode guessing: 10 tries per address per 15 minutes.
const tries = new Map();
function tooMany(ip) {
  const now = Date.now();
  const t = (tries.get(ip) || []).filter((x) => now - x < 900_000);
  t.push(now); tries.set(ip, t);
  return t.length > 10;
}

const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
// Passcodes ignore capital letters and stray spaces, so a phone keyboard that capitalizes the
// first letter can't lock anyone out.
const code = (v) => str(v, 100).toLowerCase().replace(/\s+/g, " ");
const id = () => crypto.randomBytes(8).toString("hex");

async function readBody(req, max) {
  let body = "", size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) return null;
    body += chunk;
  }
  try { return JSON.parse(body || "{}"); } catch { return undefined; }
}

const money = (v) => { const n = Math.round(Number(String(v ?? "").replace(/[$,\s]/g, "")) * 100) / 100; return Number.isFinite(n) && n >= 0 && n < 10_000_000 ? n : 0; };
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(str(v, 10)) ? str(v, 10) : "");
function fillEstimate(e, b) {
  if ("customer" in b) e.customer = str(b.customer, 100) || e.customer;
  if ("phone" in b) e.phone = str(b.phone, 30);
  if ("email" in b) e.email = str(b.email, 100);
  if ("address" in b) e.address = str(b.address, 300);
  if ("job" in b) e.job = str(b.job, 500);
  if ("notes" in b) e.notes = str(b.notes, 1000);
  if ("amount" in b) e.amount = money(b.amount);
  if ("followUp" in b) e.followUp = day(b.followUp);
  if ("status" in b && EST_STATUS.includes(b.status) && b.status !== e.status) { e.status = b.status; e.statusAt = Date.now(); }
  e.updated = Date.now();
}
// Called by the website's instant-estimate tool so every online estimate lands in the owner's list.
function logEstimate(x) {
  try {
    load();
    const e = { id: id(), created: Date.now(), source: "website", customer: "", phone: "", email: "", address: "", job: "", notes: "", amount: 0, followUp: "", status: "new", statusAt: Date.now() };
    fillEstimate(e, x);
    if (!e.customer) return;
    ests.unshift(e);
    if (ests.length > 2000) ests.length = 2000;
    saveEsts();
  } catch (err) { console.error("crew: could not log estimate", err.message); }
}

function view(job) {
  return job; // jobs hold no secrets; photo files are fetched separately with the session
}

// Returns true when the request was for the crew app (handled here).
async function handle(req, res, origin, send, notify, extras) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (!p.startsWith("/crew/")) return false;
  load();
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

  if (req.method === "GET" && p === "/crew/status") {
    return send(res, 200, { ok: true, enabled: !!SETUP_TOKEN, setup: !!auth, persistent: persistent() }, origin), true;
  }

  if (req.method === "POST" && p === "/crew/setup") {
    if (tooMany(ip)) return send(res, 429, { error: "slow_down" }, origin), true;
    const b = await readBody(req, 5000);
    if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
    if (!SETUP_TOKEN || !same(hash(str(b.token, 200), "t"), hash(SETUP_TOKEN, "t"))) return send(res, 403, { error: "bad_link" }, origin), true;
    if (auth) return send(res, 409, { error: "already_set_up" }, origin), true;
    const owner = code(b.ownerPass), crew = code(b.crewPass);
    if (owner.length < 8 || crew.length < 4 || owner === crew) return send(res, 400, { error: "weak" }, origin), true;
    const salt = crypto.randomBytes(16).toString("hex");
    const a = { salt, owner: hash(owner, salt), crew: hash(crew, salt), secret: crypto.randomBytes(32).toString("hex") };
    try { writeJson(AUTH_FILE, a); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
    auth = a;
    return send(res, 200, { ok: true }, origin), true;
  }

  if (req.method === "POST" && p === "/crew/login") {
    if (tooMany(ip)) return send(res, 429, { error: "slow_down" }, origin), true;
    const b = await readBody(req, 5000);
    if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
    if (!auth) return send(res, 409, { error: "not_set_up" }, origin), true;
    const h = hash(code(b.pass), auth.salt);
    const role = same(h, auth.owner) ? "owner" : same(h, auth.crew) ? "crew" : "";
    if (!role) return send(res, 401, { error: "wrong_passcode" }, origin), true;
    const name = role === "owner" ? "Owner" : str(b.name, 40);
    if (!name) return send(res, 400, { error: "name_needed" }, origin), true;
    const token = sign({ role, name, exp: Date.now() + SESSION_DAYS * 86400_000 });
    return send(res, 200, { ok: true, role, name, token }, origin), true;
  }

  // Work-order snapshot pushed in from outside (AMH vendor portal). Needs the import token; it can
  // only replace the stored list, never read anything back.
  if (req.method === "POST" && p === "/crew/import/workorders") {
    if (tooMany(ip)) return send(res, 429, { error: "slow_down" }, origin), true;
    const t = str(req.headers["x-import-token"], 200);
    if (!IMPORT_TOKEN || !same(hash(t, "t"), hash(IMPORT_TOKEN, "t"))) return send(res, 403, { error: "forbidden" }, origin), true;
    const b = await readBody(req, 200_000);
    if (!b || !Array.isArray(b.orders)) return send(res, 400, { error: "bad_request" }, origin), true;
    const orders = b.orders.slice(0, 300).map((o) => ({
      number: str(o.number, 30), status: str(o.status, 40), subStatus: str(o.subStatus, 60), priority: str(o.priority, 30),
      address: str(o.address, 200), city: str(o.city, 100), issues: str(String(o.issues ?? ""), 10), category: str(o.category, 60),
      occupancy: str(o.occupancy, 30), tech: str(o.tech, 60), scheduled: str(o.scheduled, 40),
    })).filter((o) => o.number);
    try { writeJson(WO_FILE, { source: str(b.source, 60) || "AMH", updated: Date.now(), orders }); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
    return send(res, 200, { ok: true, count: orders.length }, origin), true;
  }

  // Everything below needs a signed-in session.
  const me = verify((req.headers.authorization || "").replace(/^Bearer /, ""));
  if (!me) return send(res, 401, { error: "sign_in" }, origin), true;

  if (req.method === "GET" && p === "/crew/jobs") {
    return send(res, 200, { ok: true, jobs: jobs.map(view), me: { role: me.role, name: me.name }, persistent: persistent() }, origin), true;
  }

  // Owner-only dashboard: crew activity plus (when connected) who owes money in QuickBooks.
  // Techs signed in with the crew passcode can never reach this.
  if (req.method === "GET" && p === "/crew/owner/summary") {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    const weekAgo = Date.now() - 7 * 86400_000;
    const count = (s) => jobs.filter((j) => j.status === s).length;
    const techs = {};
    for (const j of jobs) {
      const t = techs[j.tech] || (techs[j.tech] = { name: j.tech, week: 0, total: 0, flagged: 0 });
      t.total++; if (j.created >= weekAgo) t.week++; if (j.status === "flagged") t.flagged++;
    }
    const crewStats = { review: count("review"), flagged: count("flagged"), open: count("open"), approved: count("approved"),
      week: jobs.filter((j) => j.created >= weekAgo).length, techs: Object.values(techs).sort((a, b) => b.week - a.week || b.total - a.total) };
    let money = { connected: false };
    if (extras && extras.receivables) {
      try { money = await extras.receivables(); } catch (e) { console.error("crew: quickbooks read failed", e.message); money = { connected: true, error: true }; }
    }
    return send(res, 200, { ok: true, crew: crewStats, money }, origin), true;
  }

  // Owner-only: website visitor numbers for both sites, including who is on the sites right now.
  if (req.method === "GET" && p === "/crew/visitors") {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    return send(res, 200, { ok: true, ...(extras && extras.visitors ? extras.visitors() : {}) }, origin), true;
  }

  // Owner-only: live truck tracking. The share link is kept on the server and only ever sent to the owner.
  if (p === "/crew/trucks") {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    let st = {}; try { st = JSON.parse(fs.readFileSync(SET_FILE, "utf8")) || {}; } catch { /* none yet */ }
    if (req.method === "GET") return send(res, 200, { ok: true, link: st.truckLink || "" }, origin), true;
    if (req.method === "POST") {
      const b = await readBody(req, 3000);
      if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
      const raw = str(b.link, 600);
      const link = raw ? truckLink(raw) : "";
      if (raw && !link) return send(res, 400, { error: "bad_truck_link" }, origin), true;
      st.truckLink = link;
      try { writeJson(SET_FILE, st); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
      return send(res, 200, { ok: true, link }, origin), true;
    }
    return send(res, 404, { error: "not_found" }, origin), true;
  }

  // Owner-only: open vendor work orders (a snapshot copied from the AMH vendor portal).
  if (req.method === "GET" && p === "/crew/workorders") {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    let wo = { updated: 0, orders: [] };
    try { wo = JSON.parse(fs.readFileSync(WO_FILE, "utf8")); } catch { /* none yet */ }
    return send(res, 200, { ok: true, source: wo.source || "AMH", updated: wo.updated || 0, orders: Array.isArray(wo.orders) ? wo.orders : [] }, origin), true;
  }

  // Owner-only estimate tracker. Techs signed in with the crew passcode can never reach this.
  if (p === "/crew/estimates" || p.startsWith("/crew/estimates/")) {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    const eid = p.split("/")[3] || "";
    if (req.method === "GET" && !eid) return send(res, 200, { ok: true, estimates: ests }, origin), true;
    if (req.method === "POST" && !eid) {
      const b = await readBody(req, 8000);
      if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
      if (!str(b.customer, 100)) return send(res, 400, { error: "customer_needed" }, origin), true;
      const e = { id: id(), created: Date.now(), source: "manual", customer: "", phone: "", email: "", address: "", job: "", notes: "", amount: 0, followUp: "", status: "new", statusAt: Date.now() };
      fillEstimate(e, b);
      ests.unshift(e);
      try { saveEsts(); } catch { ests.shift(); return send(res, 500, { error: "save_failed" }, origin), true; }
      return send(res, 200, { ok: true, estimate: e }, origin), true;
    }
    const e = ests.find((x) => x.id === eid);
    if (!e) return send(res, 404, { error: "not_found" }, origin), true;
    if (req.method === "POST") {
      const b = await readBody(req, 8000);
      if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
      fillEstimate(e, b);
      try { saveEsts(); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
      return send(res, 200, { ok: true, estimate: e }, origin), true;
    }
    if (req.method === "DELETE") {
      ests = ests.filter((x) => x.id !== eid);
      try { saveEsts(); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
      return send(res, 200, { ok: true }, origin), true;
    }
    return send(res, 404, { error: "not_found" }, origin), true;
  }

  if (req.method === "POST" && p === "/crew/jobs") {
    const b = await readBody(req, 5000);
    if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
    const customer = str(b.customer, 100);
    if (!customer) return send(res, 400, { error: "customer_needed" }, origin), true;
    const job = { id: id(), customer, address: str(b.address, 200), notes: str(b.notes, 500), tech: me.name,
      created: Date.now(), status: "open", photos: { before: [], during: [], after: [] }, review: null };
    // The owner can hand a job (for example an AMH work order) to a tech by name.
    if (me.role === "owner" && str(b.assign, 40)) {
      job.tech = str(b.assign, 40); job.assigned = true;
      if (day(b.day)) job.day = day(b.day);
      const wo = str(b.wo, 30);
      if (wo) {
        const dup = jobs.find((j) => j.wo === wo);
        if (dup) return send(res, 409, { error: "already_sent", job: view(dup) }, origin), true;
        job.wo = wo;
      }
    }
    jobs.unshift(job);
    try { saveJobs(); } catch { jobs.shift(); return send(res, 500, { error: "save_failed" }, origin), true; }
    return send(res, 200, { ok: true, job: view(job) }, origin), true;
  }

  const m = p.match(/^\/crew\/jobs\/([a-f0-9]{16})(?:\/(photos|submit|review|photo|schedule)(?:\/([a-f0-9]{16}\.jpg))?)?$/);
  if (!m) return send(res, 404, { error: "not_found" }, origin), true;
  const job = jobs.find((j) => j.id === m[1]);
  if (!job) return send(res, 404, { error: "no_job" }, origin), true;
  const [, , action, file] = m;
  const editable = job.status === "open" || job.status === "flagged";

  // Owner sets or changes the day a job is scheduled for, and who it is assigned to.
  if (action === "schedule" && req.method === "POST") {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    const b = await readBody(req, 2000);
    if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
    const before = { day: job.day, tech: job.tech, assigned: job.assigned };
    if ("day" in b) { if (day(b.day)) job.day = day(b.day); else delete job.day; }
    if (str(b.assign, 40)) { job.tech = str(b.assign, 40); job.assigned = true; }
    try { saveJobs(); } catch { Object.assign(job, before); return send(res, 500, { error: "save_failed" }, origin), true; }
    return send(res, 200, { ok: true, job: view(job) }, origin), true;
  }

  // Photo file
  if (action === "photo" && file) {
    const known = STAGES.some((s) => job.photos[s].some((ph) => ph.file === file));
    if (!known) return send(res, 404, { error: "no_photo" }, origin), true;
    const full = path.join(PHOTO_DIR, job.id, file);
    if (req.method === "GET") {
      let data;
      try { data = fs.readFileSync(full); } catch { return send(res, 404, { error: "photo_missing" }, origin), true; }
      const headers = { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" };
      if (origin) { headers["access-control-allow-origin"] = origin; headers["vary"] = "Origin"; }
      res.writeHead(200, headers); res.end(data);
      return true;
    }
    if (req.method === "DELETE") {
      if (me.role !== "owner" && !editable) return send(res, 409, { error: "locked" }, origin), true;
      for (const s of STAGES) job.photos[s] = job.photos[s].filter((ph) => ph.file !== file);
      try { saveJobs(); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
      try { fs.unlinkSync(full); } catch { /* already gone */ }
      return send(res, 200, { ok: true, job: view(job) }, origin), true;
    }
  }

  if (req.method === "POST" && action === "photos") {
    if (!editable) return send(res, 409, { error: "locked" }, origin), true;
    const b = await readBody(req, MAX_PHOTO_B64 + 5000);
    if (b === null) return send(res, 413, { error: "too_big" }, origin), true;
    if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
    const stage = STAGES.includes(b.stage) ? b.stage : "";
    const mm = typeof b.image === "string" && b.image.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    if (!stage || !mm) return send(res, 400, { error: "bad_photo" }, origin), true;
    if (job.photos[stage].length >= MAX_PHOTOS_PER_STAGE) return send(res, 409, { error: "stage_full" }, origin), true;
    const buf = Buffer.from(mm[1], "base64");
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) return send(res, 400, { error: "bad_photo" }, origin), true;
    const name = id() + ".jpg";
    try {
      fs.mkdirSync(path.join(PHOTO_DIR, job.id), { recursive: true });
      fs.writeFileSync(path.join(PHOTO_DIR, job.id, name), buf);
      job.photos[stage].push({ file: name, by: me.name, at: Date.now() });
      saveJobs();
    } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
    return send(res, 200, { ok: true, job: view(job) }, origin), true;
  }

  if (req.method === "POST" && action === "submit") {
    if (!editable) return send(res, 409, { error: "locked" }, origin), true;
    if (!job.photos.before.length || !job.photos.after.length) return send(res, 400, { error: "need_before_and_after" }, origin), true;
    job.status = "review"; job.submitted = Date.now();
    try { saveJobs(); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
    if (notify) notify(job).catch((e) => console.error("crew: notify failed", e.message));
    return send(res, 200, { ok: true, job: view(job) }, origin), true;
  }

  if (req.method === "POST" && action === "review") {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    const b = await readBody(req, 5000);
    if (!b) return send(res, 400, { error: "bad_request" }, origin), true;
    const status = b.status === "approved" ? "approved" : b.status === "flagged" ? "flagged" : "";
    if (!status) return send(res, 400, { error: "bad_request" }, origin), true;
    const note = str(b.note, 500);
    if (status === "flagged" && !note) return send(res, 400, { error: "note_needed" }, origin), true;
    job.status = status; job.review = { status, note, at: Date.now() };
    try { saveJobs(); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
    return send(res, 200, { ok: true, job: view(job) }, origin), true;
  }

  if (req.method === "DELETE" && !action) {
    if (me.role !== "owner") return send(res, 403, { error: "owner_only" }, origin), true;
    jobs = jobs.filter((j) => j.id !== job.id);
    try { saveJobs(); } catch { return send(res, 500, { error: "save_failed" }, origin), true; }
    try { fs.rmSync(path.join(PHOTO_DIR, job.id), { recursive: true, force: true }); } catch { /* nothing to remove */ }
    return send(res, 200, { ok: true }, origin), true;
  }

  return send(res, 404, { error: "not_found" }, origin), true;
}

module.exports = { handle, logEstimate, dataDir: DIR, enabled: () => !!SETUP_TOKEN };
