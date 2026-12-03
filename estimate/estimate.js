// Instant tree removal and tree trimming estimates — talks to the estimate API on Render.
{
  const root = document.getElementById("est");
  const API = root.dataset.api.replace(/\/$/, "") + "/api/estimate";
  const $ = (id) => document.getElementById(id);
  const form = $("estForm"), photosIn = $("estPhotos"), preview = $("estPreview");
  const err = $("estErr"), wait = $("estWait"), result = $("estResult"), book = $("bookForm"), go = $("estGo");
  const MAX = 3, EDGE = 1280;
  let photos = []; // { blob, dataUrl }

  // Which job the customer wants priced: "removal" or "trimming".
  const svcInputs = [...form.querySelectorAll('input[name="estService"]')];
  const picked = () => (svcInputs.find((i) => i.checked) || {}).value || ""; // "" until the customer picks
  const service = () => (picked() === "trimming" ? "trimming" : "removal");
  const NOTES_HINT = {
    removal: "e.g. Leaning toward the house, in the fenced backyard, power line runs through it",
    trimming: "e.g. Limbs over the roof, dead branches up top, raise the low limbs over the driveway",
  };
  function applyService() {
    const trim = service() === "trimming";
    const stumpRow = $("estStump") && $("estStump").closest("label");
    if (stumpRow) stumpRow.hidden = picked() !== "removal";
    if (picked()) err.textContent = "";
    $("estNotes").placeholder = NOTES_HINT[service()];
    go.textContent = trim ? "Get My Instant Trimming Estimate" : "Get My Instant Estimate";
  }
  function setService(s) {
    svcInputs.forEach((i) => (i.checked = i.value === s));
    applyService();
  }
  svcInputs.forEach((i) => i.addEventListener("change", applyService));
  window.setEstService = setService; // used by the home page upload buttons
  if (/[?&]service=trimming\b/.test(location.search) || location.hash === "#trimming") setService("trimming");
  else applyService();

  const money = (n) => "$" + Math.round(n).toLocaleString("en-US");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, EDGE / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        const dataUrl = c.toDataURL("image/jpeg", 0.82);
        c.toBlob((blob) => resolve({ blob, dataUrl }), "image/jpeg", 0.82);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("read")); };
      img.src = url;
    });
  }

  function drawPreview() {
    preview.innerHTML = photos.map((p, i) =>
      `<figure style="margin:0;position:relative"><img src="${p.dataUrl}" alt="Tree photo ${i + 1}">
       <button type="button" class="linkbtn" data-rm="${i}" aria-label="Remove photo ${i + 1}" style="position:absolute;top:2px;right:6px;color:#fff;text-shadow:0 0 4px #000;text-decoration:none;font-size:1.3rem">&times;</button></figure>`).join("");
  }

  preview.addEventListener("click", (e) => {
    const i = e.target.dataset.rm;
    if (i !== undefined) { photos.splice(Number(i), 1); drawPreview(); }
  });

  photosIn.addEventListener("change", async () => {
    err.textContent = "";
    const files = [...photosIn.files].filter((f) => f.type.startsWith("image/"));
    photosIn.value = "";
    for (const f of files) {
      if (photos.length >= MAX) { err.textContent = `Up to ${MAX} photos, please.`; break; }
      try { photos.push(await shrink(f)); } catch { err.textContent = "One of those photos couldn't be opened. Try a JPG or PNG."; }
    }
    drawPreview();
  });

  function show(el) { [form, wait, result].forEach((x) => (x.hidden = x !== el)); }

  function renderPrice(data) {
    const t = data.tree, p = data.price;
    const facts = [
      t.height_ft && `About ${Math.round(t.height_ft)} ft tall`,
      t.trunk_diameter_in && `Trunk about ${Math.round(t.trunk_diameter_in)}&Prime; wide`,
      t.species_guess && t.species_guess !== "unknown" && `Looks like ${esc(t.species_guess)}`,
    ].filter(Boolean);
    const trim = p.service === "trimming";
    const work = p.work ?? p.removal;
    const rows = [
      [`${trim ? "Tree trimming" : "Tree removal"} (${p.size} tree)`, p.base],
      ...p.adders.map((a) => [a.label, a.amount]),
    ];
    // Each line is rounded to the nearest $25, so true up the lines to match the total.
    const diff = work - rows.reduce((s, r) => s + r[1], 0);
    if (diff !== 0 && rows.length > 1) rows[rows.length - 1][1] += diff;
    else if (diff > 0) rows.push(["Minimum job", diff]);
    if (p.includeStump) rows.push(["Stump grinding", p.stumpPrice]);

    result.innerHTML = `
      <p class="price-label">Your estimated price</p>
      <p class="price">${money(p.total)}</p>
      <p class="price-sub">${trim ? "Tree trimming, cleanup and haul-away" : p.includeStump ? "Tree removal, cleanup and stump grinding" : "Tree removal and cleanup"}</p>
      ${t.summary ? `<p>${esc(t.summary)}</p>` : ""}
      ${facts.length ? `<ul class="tree-facts">${facts.map((f) => `<li>${f}</li>`).join("")}</ul>` : ""}
      <table class="breakdown"><tbody>
        ${rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${money(r[1])}</td></tr>`).join("")}
        <tr class="total"><td>Estimated total</td><td>${money(p.total)}</td></tr>
      </tbody></table>
      ${!trim && !p.includeStump ? `<p>Add stump grinding for about ${money(p.stumpPrice)}.</p>` : ""}
      ${trim ? `<p>Price is for a standard trim of one tree: dead and broken limbs out, limbs cleared off the roof and lines, and the canopy thinned or raised.</p>` : ""}
      <p class="note">This is an estimate from your photos. We confirm the final price before any work starts, and we'll always tell you first if the job is different from what the photo showed.</p>
      <div class="est-actions">
        <a class="btn" href="#bookForm">Approve &amp; pick a date</a>
        <a class="btn outline" href="tel:+16158012496">Call (615) 801-2496</a>
      </div>
      <p style="margin-top:14px"><button type="button" class="linkbtn" id="estAgain">Try different photos</button></p>`;
    return `${trim ? "TRIMMING" : "REMOVAL"} ${money(p.total)} (${p.size} tree${p.adders.length ? ", " + p.adders.map((a) => a.label.toLowerCase()).join(", ") : ""}${p.includeStump ? ", with stump grinding" : ""})`;
  }

  function renderNoPrice(reason, tree) {
    const msg = {
      no_tree: "We couldn't spot a tree clearly in that photo. Try a photo taken from farther back that shows the whole tree.",
      too_large: "This looks like a very large tree, so we'd like to see it in person to give you an accurate price.",
      low_confidence: "We can't judge the size well from this photo. Try one taken from farther back with the house, a fence or a person in the shot, or send it to us and we'll price it ourselves.",
    }[reason] || "We'd like to take a closer look at this one.";
    result.innerHTML = `
      <p class="price-label">Let's take a closer look</p>
      <p>${msg}</p>
      ${tree && tree.summary ? `<p>${esc(tree.summary)}</p>` : ""}
      <div class="est-actions">
        <a class="btn" href="#bookForm">Send photos for a free quote</a>
        <a class="btn outline" href="tel:+16158012496">Call (615) 801-2496</a>
      </div>
      <p style="margin-top:14px"><button type="button" class="linkbtn" id="estAgain">Try different photos</button></p>`;
    return `No instant price (${service()}): ` + reason;
  }

  const contact = () => ({
    name: $("estName").value.trim(), phone: $("estPhone").value.trim(),
    email: $("estEmail").value.trim(), address: $("estAddress").value.trim(),
  });

  // Emails Reilly's every instant-quote lead, even if the customer doesn't approve it.
  let leadSent = false;
  function sendLead(summary) {
    if (leadSent) return;
    leadSent = true;
    const c = contact();
    fetch("https://formsubmit.co/ajax/reillys.tree.services@gmail.com", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        _subject: "New instant quote lead - website", _template: "table",
        name: c.name, phone: c.phone, email: c.email || "(none)", address: c.address,
        service: service() === "trimming" ? "Tree trimming" : "Tree removal",
        instant_estimate: summary, customer_notes: $("estNotes").value || "(none)",
        status: "Saw the price, has NOT approved yet",
      }),
    }).catch(() => {});
  }

  function fillBooking(summary, data) {
    const c = contact();
    $("bk-name").value = c.name; $("bk-phone").value = c.phone;
    $("bk-email").value = c.email; $("bk-address").value = c.address;
    const who = $("bkWho");
    if (who) who.textContent = `${c.name} \u00B7 ${c.phone} \u00B7 ${c.address}`;
    $("bkEstimate").value = summary;
    $("bkDetails").value = data && data.tree ? JSON.stringify(data.tree) : "";
    $("bkNotes").value = $("estNotes").value;
    try {
      const dt = new DataTransfer();
      photos.forEach((p, i) => dt.items.add(new File([p.blob], `tree-photo-${i + 1}.jpg`, { type: "image/jpeg" })));
      $("bkPhotos").files = dt.files;
    } catch { /* older browsers: photos just won't attach */ }
    book.hidden = false;
    const d = $("bk-date");
    if (d) d.min = earliestDate();
  }

  // Whole-day jobs: the earliest day must start at least 24 hours from now.
  function earliestDate() {
    const t = new Date(Date.now() + 24 * 3600 * 1000);
    if (t.getHours() || t.getMinutes()) t.setDate(t.getDate() + 1);
    if (t.getDay() === 0) t.setDate(t.getDate() + 1); // no Sunday work
    const p = (n) => String(n).padStart(2, "0");
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
  }

  book.addEventListener("submit", (e) => {
    const d = $("bk-date");
    const msg = dateProblem(d && d.value);
    if (msg) { e.preventDefault(); d.setCustomValidity(msg); d.reportValidity(); }
  });

  function dateProblem(v) {
    if (!v) return "";
    if (v < earliestDate()) return "Please pick a date at least 24 hours from now.";
    if (new Date(v + "T12:00:00").getDay() === 0) return "We don't work on Sundays. Please pick another day.";
    return "";
  }
  if ($("bk-date")) $("bk-date").addEventListener("input", (e) => {
    const m = dateProblem(e.target.value);
    e.target.setCustomValidity(m);
    if (m) e.target.reportValidity();
  });

  result.addEventListener("click", (e) => {
    if (e.target.id === "estAgain") { leadSent = false; book.hidden = true; show(form); form.scrollIntoView({ behavior: "smooth" }); }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    if (svcInputs.length && !picked()) { err.textContent = "Choose tree removal or tree trimming at the top."; svcInputs[0].closest("fieldset").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    if (!photos.length) { err.textContent = "Add at least one photo of the tree."; return; }
    for (const id of ["estName", "estPhone", "estAddress"]) {
      const el = $(id);
      if (!el.value.trim()) { err.textContent = "Please fill in your name, phone number and property address."; el.focus(); return; }
    }
    if ($("estPhone").value.replace(/\D/g, "").length < 10) { err.textContent = "Please enter a full phone number."; $("estPhone").focus(); return; }
    go.disabled = true; show(wait);
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ photos: photos.map((p) => p.dataUrl), notes: $("estNotes").value, stump: service() === "removal" && $("estStump").checked, service: service(), contact: contact() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const m = { busy: "We're getting a lot of estimate requests right now. Please try again in a little while, or send your photos below.",
                    bad_photo: "That photo couldn't be read. Try a JPG or PNG." }[data.error];
        throw new Error(m || "Something went wrong getting your estimate. Please try again, or send your photos below and we'll price it ourselves.");
      }
      const summary = data.price.ok ? renderPrice(data) : renderNoPrice(data.price.reason, data.tree);
      show(result); fillBooking(summary, data); sendLead(summary);
      result.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (ex) {
      show(form); err.textContent = ex.message;
      fillBooking("No instant price (error)", null); sendLead("No instant price (error)");
    } finally { go.disabled = false; }
  });
}
