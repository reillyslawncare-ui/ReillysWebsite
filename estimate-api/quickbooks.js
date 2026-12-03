// Reilly's Tree Service — QuickBooks Online connection.
// Creates an estimate in QuickBooks for every instant quote and, when the customer gave an
// email address, has QuickBooks email it to them automatically (from the owner's own QuickBooks,
// with the business's branding). If no email was given, it's left as a draft for the owner to send.
//
// Environment variables (set in Render → reillys-estimate-api → Environment):
//   QBO_CLIENT_ID       from developer.intuit.com → your app → Keys and credentials
//   QBO_CLIENT_SECRET   same place
//   QBO_ENV             "sandbox" for Intuit's practice company, "production" for the real books
//   QBO_REALM_ID        the QuickBooks Company ID this site is allowed to connect to (not a secret).
//                       The connect link only works for someone who can sign in to that company.
//   QBO_REDIRECT_URI    optional; defaults to https://reillys-estimate-api.onrender.com/qbo/callback
//   QBO_TOKEN_FILE      optional; where the connection is saved (default /var/data/qbo-token.json)
//
// No npm packages needed.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const CLIENT_ID = process.env.QBO_CLIENT_ID || "";
const CLIENT_SECRET = process.env.QBO_CLIENT_SECRET || "";
const ENV = (process.env.QBO_ENV || "sandbox").toLowerCase() === "production" ? "production" : "sandbox";
const REALM_ID = (process.env.QBO_REALM_ID || "").replace(/\s/g, "");
const REDIRECT_URI = process.env.QBO_REDIRECT_URI || "https://reillys-estimate-api.onrender.com/qbo/callback";
const TOKEN_FILE = process.env.QBO_TOKEN_FILE || "/var/data/qbo-token.json";
const API_BASE = ENV === "production" ? "https://quickbooks.api.intuit.com" : "https://sandbox-quickbooks.api.intuit.com";
const AUTH_URL = "https://appcenter.intuit.com/connect/oauth2";
const TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const SCOPE = "com.intuit.quickbooks.accounting";
const MINOR = "75";

// The note printed on every estimate.
const MEMO = "Preliminary estimate from photo. Final price confirmed on site before any work starts.";

const configured = () => !!(CLIENT_ID && CLIENT_SECRET && REALM_ID);

// ---- saved connection (refresh token + company id) ----
let token = null; // { realmId, refresh_token, access_token, access_expires }
let lastSaveError = null;

function loadToken() {
  if (!token) {
    try { token = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")); } catch { token = null; }
  }
  // Ignore a saved connection to a different company than the one allowed in settings.
  if (token && String(token.realmId) !== REALM_ID) return null;
  return token;
}

function saveToken(t) {
  token = t;
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(t), { mode: 0o600 });
    lastSaveError = null;
  } catch (e) {
    // Still works until the next restart; status page shows the warning.
    lastSaveError = e.message;
    console.error("qbo: could not save connection to disk:", e.message);
  }
}

// Intuit's discovery document lists the current sign-in and token addresses. Use it, and fall
// back to the well-known addresses above if it can't be reached.
const DISCOVERY_URL = ENV === "production"
  ? "https://developer.api.intuit.com/.well-known/openid_configuration"
  : "https://developer.api.intuit.com/.well-known/openid_sandbox_configuration";
let endpoints = null, endpointsAt = 0;
async function discover() {
  if (endpoints && Date.now() - endpointsAt < 86400_000) return endpoints;
  try {
    const res = await fetch(DISCOVERY_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    const d = await res.json();
    const ok = (u) => typeof u === "string" && /^https:\/\/[a-z0-9.-]+\.intuit\.com\//.test(u);
    if (ok(d.authorization_endpoint) && ok(d.token_endpoint)) {
      endpoints = { auth: d.authorization_endpoint, token: d.token_endpoint }; endpointsAt = Date.now();
      return endpoints;
    }
  } catch (e) { console.error("qbo: discovery document not available, using defaults:", e.message); }
  return endpoints || { auth: AUTH_URL, token: TOKEN_URL };
}
// Intuit support asks for this id when troubleshooting, so keep it in the logs.
const tid = (res) => res.headers.get("intuit_tid") || "";

async function tokenRequest(params) {
  const res = await fetch((await discover()).token, {
    method: "POST",
    headers: {
      authorization: "Basic " + Buffer.from(CLIENT_ID + ":" + CLIENT_SECRET).toString("base64"),
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(params).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    console.error("qbo: token request failed", res.status, "intuit_tid=" + tid(res));
    throw new Error("qbo_token_" + (data.error || res.status));
  }
  return data;
}

let refreshing = null;
async function accessToken() {
  const t = loadToken();
  if (!t || !t.refresh_token) throw new Error("qbo_not_connected");
  if (t.access_token && Date.now() < t.access_expires - 60_000) return t.access_token;
  if (!refreshing) {
    refreshing = tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token })
      .then((d) => {
        saveToken({
          realmId: t.realmId,
          refresh_token: d.refresh_token || t.refresh_token, // Intuit may hand back a new one: always keep the latest
          access_token: d.access_token,
          access_expires: Date.now() + (Number(d.expires_in) || 3600) * 1000,
        });
        return d.access_token;
      })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function api(method, pathAndQuery, body) {
  const t = loadToken();
  const at = await accessToken();
  const sep = pathAndQuery.includes("?") ? "&" : "?";
  const res = await fetch(`${API_BASE}/v3/company/${t.realmId}/${pathAndQuery}${sep}minorversion=${MINOR}`, {
    method,
    headers: { authorization: "Bearer " + at, accept: "application/json", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("qbo: api call failed", method, pathAndQuery.split("?")[0], res.status, "intuit_tid=" + tid(res));
    const f = data.Fault && data.Fault.Error && data.Fault.Error[0];
    throw new Error("qbo_api_" + res.status + (f ? ": " + f.Message + " " + (f.Detail || "") : ""));
  }
  return data;
}

const q = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const query = (sql) => api("GET", "query?query=" + encodeURIComponent(sql)).then((d) => d.QueryResponse || {});
const clean = (s, max) => String(s || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
const cleanName = (s, max) => clean(String(s || "").replace(/:/g, " "), max); // QuickBooks does not allow ":" in names

// ---- customers ----
async function findOrCreateCustomer(c) {
  const name = cleanName(c.name, 90) || "Website customer";
  if (c.email) {
    const byEmail = await query(`select * from Customer where PrimaryEmailAddr = '${q(c.email)}' maxresults 1`);
    if (byEmail.Customer && byEmail.Customer[0]) return byEmail.Customer[0];
  }
  const byName = await query(`select * from Customer where DisplayName = '${q(name)}' maxresults 1`);
  if (byName.Customer && byName.Customer[0]) {
    const found = byName.Customer[0];
    const samePhone = found.PrimaryPhone && digits(found.PrimaryPhone.FreeFormNumber) === digits(c.phone);
    if (samePhone || !c.phone) return found;
    // Different person with the same name: add the phone's last 4 digits so QuickBooks accepts it.
    return createCustomer({ ...c, name: `${name} (${digits(c.phone).slice(-4)})` });
  }
  return createCustomer({ ...c, name });
}
const digits = (s) => String(s || "").replace(/\D/g, "");

async function createCustomer(c) {
  const body = { DisplayName: cleanName(c.name, 100), Notes: "Added by the website instant estimate tool." };
  if (c.email) body.PrimaryEmailAddr = { Address: c.email };
  if (c.phone) body.PrimaryPhone = { FreeFormNumber: clean(c.phone, 30) };
  if (c.address) { body.BillAddr = { Line1: clean(c.address, 400) }; body.ShipAddr = { Line1: clean(c.address, 400) }; }
  try {
    return (await api("POST", "customer", body)).Customer;
  } catch (e) {
    if (!/Duplicate Name/i.test(e.message)) throw e;
    // The name is taken by an inactive customer or a vendor; make it unique.
    body.DisplayName = cleanName(c.name, 80) + " (website " + Date.now().toString().slice(-5) + ")";
    return (await api("POST", "customer", body)).Customer;
  }
}

// ---- service items ("Tree Removal", "Stump Grinding") ----
const itemCache = new Map();
async function findOrCreateItem(name) {
  if (itemCache.has(name)) return itemCache.get(name);
  const found = await query(`select * from Item where Name = '${q(name)}' maxresults 1`);
  let item = found.Item && found.Item[0];
  if (!item) {
    const acct = await query("select * from Account where AccountType = 'Income' and Active = true maxresults 1");
    const income = acct.Account && acct.Account[0];
    if (!income) throw new Error("qbo_no_income_account");
    item = (await api("POST", "item", {
      Name: name, Type: "Service", IncomeAccountRef: { value: income.Id, name: income.Name },
    })).Item;
  }
  const ref = { value: item.Id, name: item.Name };
  itemCache.set(name, ref);
  return ref;
}

// ---- the draft estimate ----
// contact: { name, phone, email, address }   ai: tree measurements   price: result of priceEstimate()
async function createDraftEstimate(contact, ai, price, notes) {
  if (!configured() || !loadToken()) return null;
  if (!price || !price.ok || !contact || !contact.name) return null;

  const customer = await findOrCreateCustomer(contact);
  const removalItem = await findOrCreateItem("Tree Removal");

  const size = { small: "under 30 ft", medium: "30 to 60 ft", large: "60 to 80 ft" }[price.size] || "";
  const species = ai.species_guess && ai.species_guess !== "unknown" ? ai.species_guess + " " : "";
  const desc = [
    `Remove ${species}tree, about ${Math.round(ai.height_ft)} ft tall (${size}), trunk about ${Math.round(ai.trunk_diameter_in)} in.`,
    "Includes cutting, chipping limbs, hauling off brush and wood, and cleanup.",
    price.adders.length ? "Price factors: " + price.adders.map((a) => a.label).join(", ") + "." : "",
  ].filter(Boolean).join(" ");

  const lines = [{
    DetailType: "SalesItemLineDetail", Amount: price.removal, Description: desc,
    SalesItemLineDetail: { ItemRef: removalItem, Qty: 1, UnitPrice: price.removal },
  }];
  if (price.includeStump) {
    const stumpItem = await findOrCreateItem("Stump Grinding");
    lines.push({
      DetailType: "SalesItemLineDetail", Amount: price.stumpPrice,
      Description: "Grind stump below ground level.",
      SalesItemLineDetail: { ItemRef: stumpItem, Qty: 1, UnitPrice: price.stumpPrice },
    });
  }

  const body = {
    CustomerRef: { value: customer.Id },
    Line: lines,
    TxnStatus: "Pending",
    EmailStatus: "NotSet",
    CustomerMemo: { value: MEMO },
    PrivateNote: clean(
      `Website instant estimate (AI from photo, confidence ${ai.confidence}). Phone ${contact.phone || "n/a"}. ` +
      `Address: ${contact.address || "n/a"}. Customer notes: ${notes || "none"}`, 3900),
  };
  if (contact.email) body.BillEmail = { Address: contact.email };
  if (contact.address) body.ShipAddr = { Line1: clean(contact.address, 400) };

  const est = (await api("POST", "estimate", body)).Estimate;
  console.log("qbo: estimate created", JSON.stringify({ id: est.Id, doc: est.DocNumber, total: est.TotalAmt }));

  // Setting EmailStatus alone doesn't send anything — QuickBooks only emails when you call its
  // own "send" operation. Only do this when the customer actually gave an email address.
  if (contact.email) {
    try {
      await api("POST", `estimate/${est.Id}/send?sendTo=${encodeURIComponent(contact.email)}`);
      console.log("qbo: estimate emailed to customer", JSON.stringify({ id: est.Id, to: contact.email }));
    } catch (e) {
      // The estimate still exists as a draft in QuickBooks even if the send call fails.
      console.error("qbo: could not email estimate", est.Id, e.message);
    }
  } else {
    console.log("qbo: no customer email given — left as a draft for the owner to send", est.Id);
  }

  return { id: est.Id, docNumber: est.DocNumber, total: est.TotalAmt };
}

// ---- one-time connect pages (owner only) ----
const states = new Map(); // state -> expiry
const page = (res, status, title, body) => {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
    `<body style="font-family:system-ui;max-width:560px;margin:60px auto;padding:0 20px;line-height:1.5"><h1>${title}</h1>${body}</body>`);
};

// Returns true if it handled the request.
async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  if (req.method !== "GET" || !url.pathname.startsWith("/qbo/")) return false;

  if (url.pathname === "/qbo/status") {
    const t = loadToken();
    let working = "";
    if (t) {
      try { await api("GET", "companyinfo/" + t.realmId); working = "yes"; }
      catch (e) { working = "no (" + e.message.slice(0, 40).replace(/</g, "&lt;") + ")"; }
    }
    page(res, 200, "QuickBooks connection",
      `<p>Mode: <b>${ENV}</b></p><p>Keys set: <b>${configured() ? "yes" : "no"}</b></p>` +
      `<p>Connected: <b>${t ? "yes" : "no"}</b></p>` + (t ? `<p>QuickBooks answering: <b>${working}</b></p>` : "") +
      (lastSaveError ? `<p style="color:#b00">Warning: the connection could not be saved to disk (${lastSaveError}). It will be lost when the server restarts.</p>` : ""));
    return true;
  }

  // Intuit sends the owner here after they disconnect the app inside QuickBooks.
  if (url.pathname === "/qbo/disconnect") {
    const t = loadToken();
    let still = false;
    if (t) { try { await api("GET", "companyinfo/" + t.realmId); still = true; } catch { still = false; } }
    if (t && !still) { token = null; try { fs.unlinkSync(TOKEN_FILE); } catch { /* nothing saved */ } }
    page(res, 200, still ? "QuickBooks is still connected" : "QuickBooks is disconnected",
      still ? "<p>To disconnect, open QuickBooks, go to Apps, find this app and choose Disconnect.</p>"
            : "<p>The website will no longer create estimates in QuickBooks. You can reconnect any time from the connect link.</p>");
    return true;
  }

  if (url.pathname === "/qbo/connect") {
    if (!configured()) { page(res, 503, "Not set up", "<p>QuickBooks keys are not set in Render yet.</p>"); return true; }
    const state = crypto.randomBytes(24).toString("hex");
    states.set(state, Date.now() + 15 * 60_000);
    const to = (await discover()).auth + "?" + new URLSearchParams({
      client_id: CLIENT_ID, response_type: "code", scope: SCOPE, redirect_uri: REDIRECT_URI, state,
    });
    res.writeHead(302, { location: to, "cache-control": "no-store" });
    res.end();
    return true;
  }

  if (url.pathname === "/qbo/callback") {
    const state = url.searchParams.get("state");
    const exp = states.get(state);
    states.delete(state);
    if (!exp || exp < Date.now()) { page(res, 400, "Link expired", "<p>Please start again from the connect link.</p>"); return true; }
    if (url.searchParams.get("error")) { page(res, 400, "Not connected", "<p>QuickBooks was not connected.</p>"); return true; }
    if (String(url.searchParams.get("realmId") || "") !== REALM_ID) {
      page(res, 403, "Wrong company", "<p>That is not the QuickBooks company this website is set up for. Nothing was connected.</p>");
      return true;
    }
    try {
      const d = await tokenRequest({ grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: REDIRECT_URI });
      saveToken({
        realmId: url.searchParams.get("realmId"),
        refresh_token: d.refresh_token,
        access_token: d.access_token,
        access_expires: Date.now() + (Number(d.expires_in) || 3600) * 1000,
      });
      itemCache.clear();
      page(res, 200, "QuickBooks is connected", `<p>Mode: <b>${ENV}</b>. New instant quotes will now show up in QuickBooks, and customers who gave an email address will be emailed their estimate automatically.</p>` +
        (lastSaveError ? `<p style="color:#b00">Warning: could not save to disk (${lastSaveError}).</p>` : ""));
    } catch (e) {
      console.error("qbo: connect failed", e.message);
      page(res, 502, "Could not connect", "<p>QuickBooks did not accept the connection. Please try again.</p>");
    }
    return true;
  }

  return false;
}

// ---- read-only: who owes money (for the owner's private dashboard) ----
// Never changes anything in QuickBooks.
async function receivables() {
  if (!configured() || !loadToken()) return { connected: false };
  const r = await query("select * from Invoice where Balance > '0' orderby DueDate maxresults 200");
  const today = Date.now();
  const invoices = (r.Invoice || []).map((i) => {
    const due = i.DueDate ? Date.parse(i.DueDate + "T23:59:59") : null;
    return {
      number: i.DocNumber || "",
      customer: (i.CustomerRef && i.CustomerRef.name) || "Customer",
      balance: Number(i.Balance) || 0,
      total: Number(i.TotalAmt) || 0,
      date: i.TxnDate || "",
      due: i.DueDate || "",
      daysOverdue: due && due < today ? Math.floor((today - due) / 86400_000) : 0,
    };
  });
  const sum = (list) => Math.round(list.reduce((n, i) => n + i.balance, 0) * 100) / 100;
  return { connected: true, mode: ENV, total: sum(invoices), overdue: sum(invoices.filter((i) => i.daysOverdue > 0)), invoices };
}

module.exports = { handle, createDraftEstimate, receivables, configured, MEMO, ENV };
