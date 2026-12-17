// Reilly's Tree Service — emails the instant estimate straight to the customer, with a copy to
// the owner. Uses SendGrid's plain REST API (one fetch call, no npm package needed).
//
// Environment variables (Render -> reillys-estimate-api -> Environment):
//   SENDGRID_API_KEY   from sendgrid.com -> Settings -> API Keys (needs "Mail Send" permission)
//   MAIL_FROM          the address verified under Settings -> Sender Authentication ->
//                       Single Sender Verification, e.g. reillys.tree.services@gmail.com
//   MAIL_FROM_NAME     optional, shown as the "from" name. Defaults to "Reilly's Tree Service".
//   OWNER_EMAIL        optional, where the owner's copy goes. Defaults to MAIL_FROM.
//
// No npm packages needed.

const { MEMO } = require("./quickbooks");

const FROM = (process.env.MAIL_FROM || "").trim();
const FROM_NAME = process.env.MAIL_FROM_NAME || "Reilly's Tree Service";
const OWNER = (process.env.OWNER_EMAIL || FROM).trim();
const KEY = process.env.SENDGRID_API_KEY || "";

const configured = () => !!(KEY && FROM);

const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "$" + Math.round(n).toLocaleString("en-US");

function rows(price) {
  const r = price.service === "trimming"
    ? [["Tree trimming and cleanup", price.work]]
    : [["Tree removal", price.removal]];
  if (price.includeStump) r.push(["Stump grinding", price.stumpPrice]);
  return r;
}

function estimateHtml(contact, ai, price) {
  const species = ai.species_guess && ai.species_guess !== "unknown" ? ai.species_guess + " " : "";
  return `
    <div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:0 auto;color:#222">
      <h2 style="color:#3d5a2a;margin-bottom:4px">Reilly's Tree Service</h2>
      <p style="color:#555;margin-top:0">Your instant estimate</p>
      <p>Hi ${esc(contact.name || "there")},</p>
      <p>Thanks for sending photos of your ${esc(species)}tree. Here's our instant estimate:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        ${rows(price).map((r) => `<tr><td style="padding:6px 0;border-bottom:1px solid #ddd">${esc(r[0])}</td><td style="padding:6px 0;border-bottom:1px solid #ddd;text-align:right">${money(r[1])}</td></tr>`).join("")}
        <tr><td style="padding:10px 0;font-weight:bold">Estimated total</td><td style="padding:10px 0;font-weight:bold;text-align:right">${money(price.total)}</td></tr>
      </table>
      <p style="color:#555;font-size:13px">${esc(MEMO)}</p>
      ${contact.address ? `<p>Property: ${esc(contact.address)}</p>` : ""}
      <p>Reply to this email, or call or text us at <a href="tel:+16158012496">(615) 801-2496</a>, to schedule.</p>
      <p>&mdash; Reilly's Tree Service</p>
    </div>`;
}

function estimateText(contact, ai, price, notes) {
  const species = ai.species_guess && ai.species_guess !== "unknown" ? ai.species_guess + " " : "";
  return [
    `Reilly's Tree Service -- Your instant estimate`,
    ``,
    `Hi ${contact.name || "there"},`,
    `Thanks for sending photos of your ${species}tree. Here's our instant estimate:`,
    ``,
    ...rows(price).map((r) => `${r[0]}: ${money(r[1])}`),
    `Estimated total: ${money(price.total)}`,
    ``,
    MEMO,
    contact.address ? `Property: ${contact.address}` : "",
    `Call or text (615) 801-2496 to schedule.`,
  ].filter(Boolean).join("\n");
}

async function send(payload) {
  const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    headers: { authorization: "Bearer " + KEY, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error("sendgrid_" + res.status + ": " + t.slice(0, 300));
  }
}

// contact: { name, phone, email, address }   ai: tree measurements   price: result of priceEstimate()
async function sendEstimateEmail(contact, ai, price, notes) {
  if (!configured() || !price || !price.ok || !contact) return;
  const from = { email: FROM, name: FROM_NAME };
  const subject = `Your tree service estimate — ${money(price.total)}`;

  if (contact.email) {
    const to = { email: contact.email };
    if (contact.name) to.name = contact.name;
    const personalization = { to: [to] };
    await send({
      personalizations: [personalization],
      from, subject,
      content: [
        { type: "text/plain", value: estimateText(contact, ai, price, notes) },
        { type: "text/html", value: estimateHtml(contact, ai, price) },
      ],
    });
    console.log("mail: estimate emailed to customer", JSON.stringify({ to: contact.email }));
  }
}

// Owner copy of every website instant-estimate lead, with the customer's tree photos attached.
// photos: data URLs (data:image/jpeg;base64,...) exactly as the customer uploaded them.
async function sendOwnerLead(contact, ai, price, notes, photos, service) {
  if (!configured() || !OWNER || !contact) return;
  const ok = price && price.ok;
  const lines = [
    `New website instant estimate${ok ? "" : " (could not be priced automatically - needs a look)"}`,
    ``,
    `Name: ${contact.name || "n/a"}`,
    `Phone: ${contact.phone || "n/a"}`,
    `Email: ${contact.email || "n/a (nothing was sent to the customer)"}`,
    `Address: ${contact.address || "n/a"}`,
    `Service: ${service === "trimming" ? "Tree trimming" : "Tree removal"}${ok && price.includeStump ? " + stump grinding" : ""}`,
    ``,
    ...(ok ? [...rows(price).map((r) => `${r[0]}: ${money(r[1])}`), `Estimated total: ${money(price.total)}`] : []),
    ai && ai.height_ft ? `Tree: about ${ai.height_ft} ft tall, ${ai.trunk_diameter_in || "?"} in trunk${ai.species_guess && ai.species_guess !== "unknown" ? ", " + ai.species_guess : ""}` : "",
    ai && ai.summary ? `Notes from the photo check: ${ai.summary}` : "",
    `Customer notes: ${notes || "none"}`,
    ``,
    `The customer's photos are attached.`,
  ].filter((l) => l !== "").join("\n");
  const attachments = (photos || []).map((p, i) => {
    const m = /^data:(image\/(jpeg|png|webp));base64,(.+)$/.exec(p || "");
    if (!m) return null;
    const ext = m[2] === "jpeg" ? "jpg" : m[2];
    return { content: m[3], type: m[1], filename: `tree-photo-${i + 1}.${ext}`, disposition: "attachment" };
  }).filter(Boolean);
  const payload = {
    personalizations: [{ to: [{ email: OWNER }] }],
    from: { email: FROM, name: FROM_NAME },
    subject: `New instant estimate - ${contact.name || "website lead"}${ok ? " - " + money(price.total) : ""}`,
    content: [{ type: "text/plain", value: lines }],
  };
  if (attachments.length) payload.attachments = attachments;
  if (contact.email) payload.reply_to = { email: contact.email, name: contact.name || undefined };
  await send(payload);
  console.log("mail: owner lead sent", JSON.stringify({ photos: attachments.length }));
}

// Tells the owner that a tech sent a job's photos in for review. No photos are attached;
// they stay in the private crew app.
async function sendCrewNotice(job) {
  if (!configured() || !OWNER || !job) return;
  const n = (s) => (job.photos[s] || []).length;
  const body = `${job.tech} sent job photos for your review.\n\n` +
    `Customer: ${job.customer}\nAddress: ${job.address || "n/a"}\nNotes: ${job.notes || "none"}\n` +
    `Photos: ${n("before")} before, ${n("during")} during, ${n("after")} after\n\n` +
    `Review it here: https://www.reillys-tree-services.com/crew/`;
  await send({
    personalizations: [{ to: [{ email: OWNER }] }],
    from: { email: FROM, name: FROM_NAME },
    subject: `Job photos to review — ${job.customer}`,
    content: [{ type: "text/plain", value: body }],
  });
}


// Lawn care website booking: owner gets the request; the customer gets a short confirmation if they gave an email.
async function sendLawnBooking(b) {
  if (!configured() || !OWNER) throw new Error("mail_not_configured");
  const from = { email: FROM, name: "Reilly's Lawn Care" };
  const priceLine = b.price ? `$${b.price} per mow` : "Custom quote (over 1 acre)";
  const lines = [
    "New lawn care booking request from reillys-lawn-care.com",
    "",
    `Name: ${b.name}`,
    `Phone: ${b.phone}`,
    `Email: ${b.email || "n/a"}`,
    `Address: ${b.address}`,
    `Property: ${b.property || "n/a"}`,
    `Lot size: ${b.lotLabel}`,
    `How often: ${b.freqLabel}`,
    `Price: ${priceLine}`,
    `Wanted start: ${b.start || "as soon as possible"}`,
    `Extra services to quote: ${b.extras.length ? b.extras.join(", ") : "none"}`,
    `Notes: ${b.notes || "none"}`,
    "",
    "Call or text them to confirm the first cut.",
  ].join("\n");
  const owner = {
    personalizations: [{ to: [{ email: OWNER }] }],
    from, subject: `Lawn booking - ${b.name} - ${b.freqLabel}, ${priceLine}`,
    content: [{ type: "text/plain", value: lines }],
  };
  if (b.email) owner.reply_to = { email: b.email, name: b.name };
  await send(owner);
  if (b.email) {
    const body = [
      `Hi ${b.name},`,
      "",
      "Thanks for booking with Reilly's Lawn Care. We got your request:",
      "",
      `Address: ${b.address}`,
      `Lot size: ${b.lotLabel}`,
      `How often: ${b.freqLabel}`,
      `Price: ${priceLine}`,
      b.extras.length ? `Also quoting: ${b.extras.join(", ")}` : "",
      "",
      "Brandon will call or text you shortly to confirm your first cut. Nothing is charged until the work is done.",
      "Questions? Call or text 615-801-2496.",
      "",
      "- Reilly's Lawn Care",
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
    await send({
      personalizations: [{ to: [{ email: b.email, name: b.name }] }],
      from, subject: "Your lawn care request - Reilly's Lawn Care",
      content: [{ type: "text/plain", value: body }],
    }).catch((e) => console.error("mail: lawn customer confirm failed", e.message));
  }
}

module.exports = { sendLawnBooking, sendEstimateEmail, sendOwnerLead, sendCrewNotice, configured };
