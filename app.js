"use strict";

const state = {
  data: null, filtered: [], selectedId: null, map: null, markers: new Map(), satelliteLayer: null, showSatellites: false,
  focusId: null, tileErrors: 0, myList: {}, rendered: { research: false, sources: false }, sourcesShown: 100,
  mapFitted: false, moveTimer: null, folds: {}, unmatched: [],
};
const $ = (id) => document.getElementById(id);
const ukBounds = [[49.1, -8.7], [60.9, 2.1]];
const dateFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const stackedLayout = () => matchMedia("(max-width: 1020px)").matches;
const element = (tag, className, content) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = String(content);
  return node;
};
const readable = (value) => String(value ?? "").replaceAll("_", " ").replace(/\b[a-z]/g, (char) => char.toUpperCase());
const formatDate = (value) => {
  if (!value) return "Not recorded";
  const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.getTime()) ? String(value) : dateFormatter.format(date);
};
const safeURL = (value) => {
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : null; } catch { return null; }
};
function externalLink(label, url, className = "") {
  const href = safeURL(url);
  const link = element(href ? "a" : "span", className, label);
  if (href) { link.href = href; link.target = "_blank"; link.rel = "noopener noreferrer"; }
  return link;
}
const listValue = (value) => Array.isArray(value) ? value.join(", ") : value || "Not recorded";
function announce(message) { $("live-message").textContent = message; }

// ---- My list: private notes kept in this browser only, never in the evidence database ----
const MY_LIST_KEY = "atlas.myList.v1";
const MY_STATUSES = { customer: "Customer", prospect: "Prospect", follow_up: "Follow up", not_relevant: "Not relevant" };
function loadMyList() {
  try {
    const stored = JSON.parse(localStorage.getItem(MY_LIST_KEY) || "{}");
    state.myList = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch { state.myList = {}; }
}
function saveMyList() {
  try { localStorage.setItem(MY_LIST_KEY, JSON.stringify(state.myList)); return true; } catch { return false; }
}
function setMyEntry(id, changes) {
  const entry = { ...(state.myList[id] || {}), ...changes, updated: new Date().toISOString().slice(0, 10) };
  entry.note = String(entry.note || "").trim().slice(0, 1000);
  if (!MY_STATUSES[entry.status]) delete entry.status;
  if (!entry.status && !entry.note) delete state.myList[id]; else state.myList[id] = entry;
  if (!saveMyList()) announce("Your list could not be saved in this browser.");
}
const myStatus = (unit) => state.myList[unit.id]?.status || "none";

// ---- Classification helpers ----
const EMERGENCY_LABELS = { dedicated_eye_ae: "Dedicated eye A&E", urgent_eye_clinic: "Urgent eye clinic", general_ae: "General A&E", nhs_unconfirmed: "Eye emergency: not yet confirmed", independent_none: "No eye emergency service stated" };
function emergencyKey(unit) {
  const type = unit.eye_emergency_type;
  if (type === "dedicated_eye_ae" || type === "urgent_eye_clinic" || type === "general_ae") return type;
  return unit.sector === "NHS" || unit.sector === "Public" ? "nhs_unconfirmed" : "independent_none";
}
const sizeKey = (unit) => unit.size?.band ? unit.size.band.toLowerCase() : unit.size ? "other" : "none";
const isCataractFigure = (unit) => Boolean(unit.size && String(unit.size.metric).startsWith("nod_"));
const cataractVolume = (unit) => isCataractFigure(unit) ? unit.size.value : unit.size ? -0.5 : -1;
// The regulator's overall rating for the site's registered location, if the atlas holds one.
const overallRating = (unit) => (unit.ratings || []).find((r) => r.system === "cqc" && r.service === "Overall") || null;
const ratingKey = (unit) => overallRating(unit)?.rating || "none";
const RATING_DATE_WORDS = { report_published: "report published", last_publication: "published", last_inspection: "inspected" };
const yearsSince = (isoDate, now) => (new Date(now) - new Date(isoDate)) / (365.25 * 24 * 3600 * 1000);
// Colour schemes for the map. The first item in each list is drawn on top.
const SCHEMES = {
  sector: { key: (unit) => unit.sector, items: [["NHS", "NHS", "#1a6557"], ["Public", "Public (islands)", "#2f6f9f"], ["Mixed", "Mixed: private with NHS-funded work", "#c98a1b"], ["Private", "Private", "#6b4fa0"]] },
  emergency: { key: emergencyKey, items: [["dedicated_eye_ae", "Dedicated eye A&E", "#1a6557"], ["urgent_eye_clinic", "Urgent eye clinic", "#c98a1b"], ["general_ae", "General A&E", "#2f6f9f"], ["nhs_unconfirmed", "NHS/public: not yet confirmed", "#8d9994"], ["independent_none", "Independent: none stated", "#c3cbc6"]] },
  size: { key: sizeKey, items: [["large", "Large: 3,000 or more", "#0f4c43"], ["medium", "Medium: 1,000 to 2,999", "#3f9382"], ["small", "Small: under 1,000", "#9fd3c7"], ["other", "Other published figure", "#c98a1b"], ["none", "No published figure", "#c3cbc6"]] },
  rating: { key: ratingKey, items: [["Outstanding", "CQC: Outstanding", "#0f4c43"], ["Good", "CQC: Good", "#3f9382"], ["Requires improvement", "CQC: Requires improvement", "#c98a1b"], ["Inadequate", "CQC: Inadequate", "#b3402f"], ["none", "No CQC rating held", "#c3cbc6"]] },
  mylist: { key: myStatus, items: [["customer", "Customer", "#1a6557"], ["prospect", "Prospect", "#c98a1b"], ["follow_up", "Follow up", "#b3402f"], ["not_relevant", "Not relevant", "#8d9994"], ["none", "Not on my list", "#c3cbc6"]] },
};
const activeScheme = () => SCHEMES[$("colour-by").value] || SCHEMES.sector;
function schemeItem(unit) {
  const scheme = activeScheme();
  const key = scheme.key(unit);
  const index = scheme.items.findIndex((item) => item[0] === key);
  return { index: index < 0 ? scheme.items.length : index, colour: index < 0 ? "#8d9994" : scheme.items[index][2] };
}

// ---- Sealed copies ----
// A copy made by tools/build_site.py carries the atlas as encrypted data (window.ATLAS_SEALED). It is unlocked here, in the
// browser, with the password the tester types. Standard parts only: PBKDF2 for the key, an HKDF keystream, an HMAC check.
// The key worked out from the password is remembered for this tab only, so a reload does not ask again. The password
// itself is never stored.
const SEAL_KEY = "atlas.sealKey";
const base64Bytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
async function unsealAtlas(sealed, secret) {
  const encoder = new TextEncoder();
  let master;
  if (secret.key) master = base64Bytes(secret.key);
  else {
    const passwordKey = await crypto.subtle.importKey("raw", encoder.encode(secret.password), "PBKDF2", false, ["deriveBits"]);
    master = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: base64Bytes(sealed.salt), iterations: sealed.iterations }, passwordKey, 256));
  }
  const hkdf = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveBits"]);
  const expand = async (info, bytes) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(info) }, hkdf, bytes * 8));
  const macKey = await crypto.subtle.importKey("raw", await expand("atlas-mac", 32), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const data = base64Bytes(sealed.data);
  if (!await crypto.subtle.verify("HMAC", macKey, base64Bytes(sealed.tag), data)) throw new Error("wrong-password");
  const CHUNK = 8160;
  for (let offset = 0, index = 0; offset < data.length; offset += CHUNK, index += 1) {
    const stream = await expand(`atlas-stream-${index}`, Math.min(CHUNK, data.length - offset));
    for (let i = 0; i < stream.length; i += 1) data[offset + i] ^= stream[i];
  }
  const text = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return { data: JSON.parse(text), key: btoa(String.fromCharCode(...master)) };
}
function showUnlock(message) {
  $("loading").hidden = true;
  $("unlock").hidden = false;
  $("unlock-error").textContent = message || "";
  $("unlock-error").hidden = !message;
  $("as-of").textContent = "Locked";
  $("unlock-password").focus();
}
// A shared copy shows the atlas only: the research queue and source register are working files.
function markSharedCopy() {
  document.querySelector(".tabs").hidden = true;  // one tab left, so the tab bar is not needed
  document.querySelector(".local-badge").lastChild.textContent = "Shared test copy";
  document.querySelector(".site-footer span:last-child").textContent = "Test copy for invited testers · Public sources only · Checked by AI, human sign-off pending";
}
async function loadAtlas(password) {
  const sealed = window.ATLAS_SEALED;
  let secret = { password };
  if (sealed) markSharedCopy();
  if (sealed && password === undefined) {
    let remembered = null;
    try { remembered = sessionStorage.getItem(SEAL_KEY); } catch { remembered = null; }
    if (remembered === null) { showUnlock(); return; }
    secret = { key: remembered };
  }
  $("loading").hidden = false;
  $("load-error").hidden = true;
  $("unlock").hidden = true;
  try {
    let data;
    if (sealed) {
      let opened;
      try { opened = await unsealAtlas(sealed, secret); } catch (error) {
        try { sessionStorage.removeItem(SEAL_KEY); } catch { /* storage unavailable */ }
        // A remembered key that no longer fits means the copy was rebuilt: just ask for the password again.
        if (secret.key) showUnlock();
        else showUnlock(error.message === "wrong-password" ? "That password did not unlock the atlas. Check it and try again." : "This browser could not unlock the atlas. Try a current version of Chrome, Edge, Firefox or Safari.");
        return;
      }
      data = opened.data;
      try { sessionStorage.setItem(SEAL_KEY, opened.key); } catch { /* storage unavailable */ }
    } else {
      const response = await fetch("/api/atlas", { cache: "no-store" });
      if (!response.ok) throw new Error("Atlas request failed");
      data = await response.json();
    }
    if (!Array.isArray(data.units) || !Array.isArray(data.sources) || !Array.isArray(data.tasks)) throw new Error("Atlas data is incomplete");
    state.data = data;
    if (data.static) markSharedCopy();
    loadMyList();
    $("as-of").textContent = `Research snapshot · ${formatDate(data.as_of)}`;
    $("coverage-note").textContent = data.coverage_note || "Partial coverage: national research is in progress.";
    $("coverage-short").textContent = `Partial coverage: ${data.units.length.toLocaleString("en-GB")} main sites reviewed so far. Research is still in progress, and only public sources are used.`;
    const check = data.sample_check;
    if (check && check.checked && !document.querySelector(".coverage-banner .coverage-check")) {
      const month = new Date(`${check.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
      const percent = (share) => `${Math.round(share * 100)}%`;
      const range = Array.isArray(check.range_95) ? `; with a sample this size the true figure is likely between ${percent(check.range_95[0])} and ${percent(check.range_95[1])}` : "";
      const uncheckable = check.cannot_check ? ` ${check.cannot_check} more could not be checked because the page was blocked, gone or a PDF.` : "";
      document.querySelector(".coverage-banner").append(element("p", "coverage-check", `Sample check, ${month}: ${check.confirmed} of ${check.checked} facts picked at random from ${check.sites} sites were confirmed on the public page they cite (${percent(check.share)}${range}).${uncheckable} The checks were made by AI reading each page; they are not a human sign-off.`));
    }
    if (data.feedback_email && !document.querySelector(".coverage-banner .missing-site")) {
      const ask = element("p", "coverage-ask", "Know a site that is not here? ");
      ask.append(missingSiteLink());
      document.querySelector(".coverage-banner").append(ask);
    }
    $("task-count").textContent = data.tasks.filter((task) => task.status !== "done").length;
    $("source-count").textContent = `${data.sources.length.toLocaleString("en-GB")} registered ${data.sources.length === 1 ? "source" : "sources"}`;
    fillGroupFilter();
    fillAreaFilter();
    const linked = siteFromLink();
    if (linked) state.selectedId = linked.id;
    $("workspace").hidden = false;
    $("loading").hidden = true;
    initialiseMap();
    applyFilters();
    if (linked && state.map && hasCoordinates(linked)) state.map.setView([linked.latitude, linked.longitude], 12, { animate: false });
  } catch {
    $("loading").hidden = true;
    $("load-error").hidden = false;
    $("as-of").textContent = "Local data unavailable";
  }
}
// Areas come from the postcode each site sits in. The list follows the Nation filter, with England's NHS regions first.
const AREA_GROUPS = { England: "England: integrated care boards", Scotland: "Scotland: health boards", Wales: "Wales: health boards", "Northern Ireland": "Northern Ireland: health and social care areas" };
const areaName = (name) => String(name || "").replace(/^NHS /, "").replace(/ Integrated Care Board$/, "").replace(/ (University |Teaching )?Health Board$/, "");
const areaKeys = (unit) => unit.area ? [unit.area.nhs_region && `region|${unit.area.nhs_region}`, unit.area.health_area && `area|${unit.nation}|${unit.area.health_area}`].filter(Boolean) : [];
function fillAreaFilter() {
  const select = $("area");
  const previous = select.value;
  const nation = $("nation").value;
  const counts = new Map();
  state.data.units.forEach((unit) => { if (!nation || unit.nation === nation) areaKeys(unit).forEach((key) => counts.set(key, (counts.get(key) || 0) + 1)); });
  const byName = (a, b) => a[0].localeCompare(b[0], "en-GB");
  select.replaceChildren(new Option("All areas", ""));
  const addGroup = (label, entries) => {
    if (!entries.length) return;
    const group = document.createElement("optgroup");
    group.label = label;
    entries.sort(byName).forEach(([key, count]) => group.append(new Option(`${areaName(key.split("|").pop())} (${count})`, key)));
    select.append(group);
  };
  addGroup("England: NHS regions", [...counts].filter(([key]) => key.startsWith("region|")));
  Object.entries(AREA_GROUPS).forEach(([name, label]) => addGroup(label, [...counts].filter(([key]) => key.startsWith(`area|${name}|`))));
  select.value = counts.has(previous) ? previous : "";
  select.disabled = !counts.size;
}
function fillGroupFilter() {
  const counts = new Map();
  state.data.units.forEach((unit) => { if (unit.group) counts.set(unit.group, (counts.get(unit.group) || 0) + 1); });
  const select = $("group");
  select.replaceChildren(new Option("All operators", ""));
  [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en-GB"))
    .forEach(([name, count]) => select.append(new Option(`${name} (${count})`, name)));
}

function initialiseMap() {
  if (state.map) return;
  if (typeof L === "undefined") {
    showMapWarning("The local map library is unavailable. The hospital directory and source records still work.");
    $("fit-results").disabled = true;
    $("uk-view").disabled = true;
    return;
  }
  state.map = L.map("map", { zoomControl: false, scrollWheelZoom: false, minZoom: 4, maxZoom: 18, attributionControl: true });
  state.map.fitBounds(ukBounds, { padding: [15, 45], animate: false });
  const initialSize = state.map.getSize();
  state.mapFitted = initialSize.x > 50 && initialSize.y > 50;
  L.control.zoom({ position: "bottomright" }).addTo(state.map);
  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    maxZoom: 19,
    detectRetina: false,
    updateWhenIdle: true,
    keepBuffer: 2
  }).addTo(state.map);
  tiles.on("tileerror", () => {
    state.tileErrors += 1;
    showMapWarning("Map tiles are unavailable. You can still browse and filter the local hospital records.");
  });
  tiles.on("loading", () => { state.tileErrors = 0; });
  tiles.on("load", () => { if (!state.tileErrors && navigator.onLine) $("map-warning").hidden = true; });
  window.addEventListener("offline", () => showMapWarning("You are offline. The local directory works; new basemap tiles need an internet connection."));
  window.addEventListener("online", () => { state.tileErrors = 0; tiles.redraw(); });
  if (!navigator.onLine) showMapWarning("You are offline. The local directory works; new basemap tiles need an internet connection.");
  // A map created while its panel is hidden or resized has the wrong size until Leaflet is told.
  if ("ResizeObserver" in window) {
    new ResizeObserver(() => {
      state.map.invalidateSize();
      const size = state.map.getSize();
      if (!state.mapFitted && size.x > 50 && size.y > 50) { state.mapFitted = true; state.map.fitBounds(ukBounds, { padding: [15, 45], animate: false }); }
    }).observe($("map"));
  }
  state.map.on("moveend", () => {
    if (!$("in-view").checked && $("sort").value !== "nearest") return;
    clearTimeout(state.moveTimer);
    state.moveTimer = setTimeout(() => applyFilters({ quiet: true }), 200);
  });
}
function showMapWarning(message) { $("map-warning").textContent = message; $("map-warning").hidden = false; }
function hasCoordinates(unit) {
  return typeof unit.latitude === "number" && Number.isFinite(unit.latitude) && unit.latitude >= -90 && unit.latitude <= 90
    && typeof unit.longitude === "number" && Number.isFinite(unit.longitude) && unit.longitude >= -180 && unit.longitude <= 180;
}
function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6371;
}
function sortUnits(units) {
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), "en-GB");
  const mode = $("sort").value;
  if (mode === "volume") return units.sort((a, b) => cataractVolume(b) - cataractVolume(a) || byName(a, b));
  if (mode === "added") return units.sort((a, b) => String(b.added_on || "").localeCompare(String(a.added_on || "")) || byName(a, b));
  if (mode === "nearest" && state.map) {
    const centre = state.map.getCenter();
    const far = (unit) => hasCoordinates(unit) ? distanceKm(centre, { lat: unit.latitude, lng: unit.longitude }) : Infinity;
    return units.sort((a, b) => far(a) - far(b) || byName(a, b));
  }
  return units.sort(byName);
}
function applyFilters(options = {}) {
  if (!state.data) return;
  const query = $("search").value.trim().toLocaleLowerCase("en-GB");
  const compactQuery = query.replace(/\s+/g, "");
  const nation = $("nation").value;
  const sector = $("sector").value;
  const eyeAE = $("eye-ae").value;
  const size = $("size").value;
  const group = $("group").value;
  const area = $("area").value;
  const mine = $("my-filter").value;
  const bounds = $("in-view").checked && state.map ? state.map.getBounds() : null;
  const hideEyelid = $("hide-eyelid").checked;
  state.filtered = sortUnits(state.data.units.filter((unit) => {
    const satelliteText = (unit.satellites || []).map((s) => `${s.name || ""} ${s.address || ""} ${s.postcode || ""}`).join(" ");
    const areaText = unit.area ? `${unit.area.nhs_region || ""} ${unit.area.health_area || ""} ${unit.area.local_authority || ""}` : "";
    const haystack = `${unit.name || ""} ${unit.city || ""} ${unit.postcode || ""} ${unit.group || ""} ${unit.operator || ""} ${areaText} ${satelliteText}`.toLocaleLowerCase("en-GB");
    const postcodes = [unit.postcode, ...(unit.satellites || []).map((s) => s.postcode)].map((p) => String(p || "").toLowerCase().replace(/\s+/g, ""));
    const matchQuery = !query || haystack.includes(query) || postcodes.some((p) => p && p.includes(compactQuery));
    const status = myStatus(unit);
    return matchQuery && (!nation || unit.nation === nation) && (!sector || unit.sector === sector)
      && (!eyeAE || (eyeAE === "stated_no" ? unit.dedicated_eye_ae === "no" : emergencyKey(unit) === eyeAE))
      && (!size || sizeKey(unit) === size) && (!group || unit.group === group) && (!area || areaKeys(unit).includes(area))
      && (!mine || (mine === "any" ? status !== "none" : status === mine))
      && (!hideEyelid || unit.surgery_scope !== "eyelid_only")
      && (!bounds || (hasCoordinates(unit) && bounds.contains([unit.latitude, unit.longitude])));
  }));
  if (!state.filtered.some((unit) => unit.id === state.selectedId)) state.selectedId = state.filtered[0]?.id ?? null;
  $("unit-count").textContent = state.filtered.length;
  const counted = state.filtered.filter(isCataractFigure);
  const total = counted.reduce((sum, unit) => sum + unit.size.value, 0);
  $("result-count").textContent = `${state.filtered.length} of ${state.data.units.length} ${state.data.units.length === 1 ? "site" : "sites"} shown`;
  $("result-volume").textContent = counted.length ? `${counted.some((unit) => unit.size.minimum) ? "At least " : ""}${total.toLocaleString("en-GB")} cataract operations a year at ${counted.length} of them (2024/25 audit)` : "No cataract audit figures for these sites";
  $("export").disabled = !state.filtered.length;
  $("fit-results").disabled = !state.map || !state.filtered.some(hasCoordinates);
  renderDirectory();
  renderMarkers();
  if (!options.quiet || !$("unit-details").contains(document.activeElement)) renderDetails();
}
function resetFilters() {
  ["search", "nation", "sector", "eye-ae", "size", "group", "my-filter"].forEach((id) => { $(id).value = ""; });
  fillAreaFilter();
  $("area").value = "";
  $("in-view").checked = false;
  $("hide-eyelid").checked = false;
  applyFilters();
}
function sizeShort(unit) {
  const s = unit.size;
  if (!s) return "No activity figure";
  const count = s.value.toLocaleString("en-GB");
  if (s.band) return `${s.band} · ${count} cataract ops`;
  return s.minimum ? `At least ${count} cataract ops` : `${count} eye day cases and stays`;
}
function renderDirectory() {
  const list = $("unit-list");
  const hadFocus = list.contains(document.activeElement);
  list.replaceChildren();
  if (!state.filtered.length) {
    const empty = element("div", "empty-state");
    empty.append(element("strong", "", "No sites match"), element("p", "", "The atlas has partial coverage. Try clearing the filters to see every site reviewed so far."));
    const clear = element("button", "text-button", "Clear filters"); clear.type = "button"; clear.addEventListener("click", resetFilters); empty.append(clear);
    if (state.data.feedback_email) empty.append(element("p", "", "Looking for a site that should be here?"), missingSiteLink());
    list.append(empty);
    return;
  }
  const query = $("search").value.trim().toLocaleLowerCase("en-GB");
  const compact = query.replace(/\s+/g, "");
  state.filtered.forEach((unit) => {
    const selected = unit.id === state.selectedId;
    const card = element("button", "unit-card");
    card.type = "button";
    card.setAttribute("aria-pressed", String(selected));
    card.tabIndex = selected ? 0 : -1;
    card.dataset.unitId = unit.id;
    const top = element("div", "card-topline");
    top.append(element("span", `sector-tag sector-${String(unit.sector).toLowerCase()}`, unit.sector), element("span", "card-nation", unit.nation));
    card.append(top, element("h3", "", unit.name), element("p", "unit-location", [unit.city, unit.postcode].filter(Boolean).join(" · ")));
    if (query) {
      const ownMatch = `${unit.name || ""} ${unit.city || ""} ${unit.postcode || ""}`.toLocaleLowerCase("en-GB").includes(query);
      const hit = !ownMatch && (unit.satellites || []).find((s) => `${s.name || ""} ${s.address || ""}`.toLocaleLowerCase("en-GB").includes(query) || String(s.postcode || "").toLowerCase().replace(/\s+/g, "").includes(compact));
      if (hit) card.append(element("p", "satellite-match", `Satellite clinic: ${hit.name}`));
    }
    const key = emergencyKey(unit);
    const badges = element("div", "card-badges");
    badges.append(element("span", `eye-ae-badge emergency-${key} ${key === "dedicated_eye_ae" ? "has-eye-ae" : ""}`, EMERGENCY_LABELS[key]));
    const status = myStatus(unit);
    if (status !== "none") badges.append(element("span", `my-badge my-${status}`, MY_STATUSES[status]));
    card.append(badges);
    const bottom = element("div", "card-bottomline");
    bottom.append(element("span", "", sizeShort(unit)), element("span", "card-arrow", "›"));
    bottom.lastChild.setAttribute("aria-hidden", "true");
    card.append(bottom);
    card.addEventListener("click", (event) => selectUnit(unit.id, true, { focusDetails: event.detail === 0 }));
    list.append(card);
  });
  const current = list.querySelector('.unit-card[aria-pressed="true"]');
  if (current) {
    if (hadFocus) current.focus({ preventScroll: true });
    keepCardInView(current);
  }
}
// One tab stop for the whole list: arrow keys move between sites, Enter or Space opens one.
function directoryKeys(event) {
  const cards = [...$("unit-list").querySelectorAll(".unit-card")];
  const index = cards.indexOf(document.activeElement);
  if (index < 0) return;
  const target = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: cards.length - 1, PageDown: index + 8, PageUp: index - 8 }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  const next = cards[Math.max(0, Math.min(cards.length - 1, target))];
  cards.forEach((card) => { card.tabIndex = card === next ? 0 : -1; });
  next.focus();
}
function markerStyle(unit, selected) {
  const fill = schemeItem(unit).colour;
  const pale = ["#c3cbc6", "#9fd3c7"].includes(fill);
  return { radius: selected ? 10 : 7, color: selected ? "#14201e" : pale ? "#6f7c76" : "#ffffff", weight: selected ? 3 : pale ? 1 : 1.5, fillColor: fill, fillOpacity: 1, opacity: 1 };
}
function renderMarkers() {
  if (!state.map) return;
  state.markers.forEach((marker) => marker.remove());
  state.markers.clear();
  const shownUnits = (state.focusId ? state.filtered.filter((unit) => unit.id === state.focusId) : state.filtered).filter(hasCoordinates);
  // Draw the least informative colours first so the others sit on top; the selected site goes last.
  [...shownUnits].sort((a, b) => (a.id === state.selectedId) - (b.id === state.selectedId) || schemeItem(b).index - schemeItem(a).index).forEach((unit) => {
    const marker = L.circleMarker([unit.latitude, unit.longitude], markerStyle(unit, unit.id === state.selectedId)).addTo(state.map);
    const tip = element("span", "map-tip");
    tip.append(element("strong", "", unit.name), element("span", "", `${unit.sector} · ${sizeShort(unit)}`));
    marker.bindTooltip(tip, { direction: "top", offset: [0, -8] });
    marker.on("click", () => selectUnit(unit.id, false));
    state.markers.set(unit.id, marker);
  });
  renderLegend(shownUnits);
  renderSatellites();
}
function renderLegend(shownUnits) {
  const scheme = activeScheme();
  const counts = new Map();
  shownUnits.forEach((unit) => { const key = scheme.key(unit); counts.set(key, (counts.get(key) || 0) + 1); });
  const legend = $("map-legend");
  legend.replaceChildren();
  scheme.items.filter(([key]) => counts.get(key)).forEach(([key, label, colour]) => {
    const row = element("span", "legend-item");
    const dot = element("span", "legend-dot");
    dot.style.background = colour;
    row.append(dot, document.createTextNode(`${label} (${counts.get(key)})`));
    legend.append(row);
  });
  if (!legend.childElementCount) legend.append(element("span", "legend-item", "No mapped sites match"));
}
function satelliteStyle(selectedParent) {
  return { radius: selectedParent ? 6 : 4, color: selectedParent ? "#14201e" : "#1c6b59", weight: 2, fillColor: "#ffffff", fillOpacity: 1, opacity: 0.9 };
}
function renderSatellites() {
  if (!state.map) return;
  if (state.satelliteLayer) state.satelliteLayer.remove();
  state.satelliteLayer = L.layerGroup().addTo(state.map);
  let shown = 0;
  state.filtered.forEach((unit) => {
    const selected = unit.id === state.selectedId;
    if (state.focusId && unit.id !== state.focusId) return;
    if (!state.showSatellites && !selected && unit.id !== state.focusId) return;
    (unit.satellites || []).filter((s) => typeof s.latitude === "number" && typeof s.longitude === "number").forEach((sat) => {
      if (selected && hasCoordinates(unit)) {
        L.polyline([[unit.latitude, unit.longitude], [sat.latitude, sat.longitude]], { color: "#14201e", weight: 1.5, opacity: 0.6, dashArray: "4 5", interactive: false }).addTo(state.satelliteLayer);
      }
      const marker = L.circleMarker([sat.latitude, sat.longitude], satelliteStyle(selected)).addTo(state.satelliteLayer);
      marker.bindTooltip(element("span", "", `${sat.name} · satellite of ${unit.name}`), { direction: "top", offset: [0, -6] });
      marker.on("click", () => selectUnit(unit.id, false));
      shown += 1;
    });
  });
  const title = $("map-title-text");
  const focused = state.focusId && state.filtered.find((unit) => unit.id === state.focusId);
  if (title) title.textContent = focused ? `${focused.name} and ${shown} satellite ${shown === 1 ? "clinic" : "clinics"}` : state.showSatellites ? `Main sites and ${shown} satellite clinics` : "Main sites";
  $("show-all").hidden = !focused;
}
function focusUnit(id) {
  const unit = state.filtered.find((item) => item.id === id);
  if (!unit || !state.map) return;
  state.focusId = id;
  state.selectedId = id;
  renderMarkers();
  const points = [unit, ...(unit.satellites || [])].filter((p) => typeof p.latitude === "number" && typeof p.longitude === "number").map((p) => [p.latitude, p.longitude]);
  if (points.length > 1) state.map.fitBounds(points, { padding: [50, 50], maxZoom: 13, animate: !reducedMotion() });
  else if (points.length) state.map.setView(points[0], 12);
  renderDetails();
  announce(`Showing only ${unit.name} and its satellite clinics. Use Show all sites to return.`);
}
function showAllSites() {
  if (!state.focusId) return;
  state.focusId = null;
  renderMarkers();
  renderDetails();
  announce("Showing all sites again.");
}
// A site has its own link (#site=<id>), so it can be bookmarked or sent to someone. Opening the link selects the site.
const siteLink = (id) => `${location.href.split("#")[0]}#site=${encodeURIComponent(id)}`;
function siteFromLink() {
  const match = /^#site=(.+)$/.exec(location.hash);
  if (!match || !state.data) return null;
  let id = match[1];
  try { id = decodeURIComponent(id); } catch { /* keep the raw text */ }
  return state.data.units.find((unit) => unit.id === id) || null;
}
// Scroll the list, never the page: on a phone the list sits below the map, and the page must not jump down to it.
function keepCardInView(card) {
  const list = $("unit-list");
  const cardBox = card.getBoundingClientRect();
  const listBox = list.getBoundingClientRect();
  if (cardBox.top < listBox.top) list.scrollTop -= listBox.top - cardBox.top;
  else if (cardBox.bottom > listBox.bottom) list.scrollTop += cardBox.bottom - listBox.bottom;
}
function selectUnit(id, zoom, options = {}) {
  if (state.focusId && id !== state.focusId) state.focusId = null;
  state.selectedId = id;
  try { history.replaceState(null, "", `#site=${encodeURIComponent(id)}`); } catch { /* links are a convenience */ }
  document.querySelectorAll(".unit-card").forEach((card) => {
    const selected = card.dataset.unitId === String(id);
    card.setAttribute("aria-pressed", String(selected));
    card.tabIndex = selected ? 0 : -1;
    if (selected && !options.focusDetails) keepCardInView(card);
  });
  renderMarkers();
  const unit = state.filtered.find((item) => item.id === id);
  if (zoom && state.map && unit && hasCoordinates(unit) && !$("in-view").checked) state.map.setView([unit.latitude, unit.longitude], Math.max(state.map.getZoom(), 11), { animate: !reducedMotion() });
  renderDetails();
  announce(`${unit?.name || "Site"} selected. Details updated.`);
  const panel = $("unit-details");
  if (options.focusDetails) panel.querySelector("h2")?.focus();
  else if (zoom && stackedLayout()) panel.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
}
// Each part of the details panel folds. A part the user opens or closes stays that way as they move between sites.
function detailSection(title, extraClass = "", options = {}) {
  const key = options.key || title;
  const section = element("details", `detail-section fold ${extraClass}`.trim());
  section.open = key in state.folds ? state.folds[key] : options.open !== false;
  const summary = element("summary", "");
  summary.append(element("h3", "", title));
  if (options.count !== undefined) summary.append(element("span", "fold-count", options.count));
  section.append(summary);
  section.addEventListener("toggle", () => { state.folds[key] = section.open; });
  return section;
}
function detailRow(label, value) {
  const row = element("div", "detail-row");
  row.append(element("span", "", label), element("strong", "", value));
  return row;
}
function myListSection(unit) {
  const section = detailSection("My list", "my-list-section", { key: "mine" });
  const entry = state.myList[unit.id] || {};
  const statusLabel = element("label", "my-label", "Status");
  statusLabel.htmlFor = "my-status";
  const select = element("select", "my-input");
  select.id = "my-status";
  select.append(new Option("Not on my list", ""));
  Object.entries(MY_STATUSES).forEach(([key, label]) => select.append(new Option(label, key)));
  select.value = entry.status || "";
  const noteLabel = element("label", "my-label", "Note");
  noteLabel.htmlFor = "my-note";
  const note = element("textarea", "my-input");
  note.id = "my-note"; note.rows = 2; note.maxLength = 1000; note.value = entry.note || "";
  note.placeholder = "For example: two of our units here; next visit due in March";
  const refresh = () => { renderDirectory(); renderMarkers(); };
  select.addEventListener("change", () => { setMyEntry(unit.id, { status: select.value }); refresh(); announce(select.value ? `Marked as ${MY_STATUSES[select.value]}.` : "Removed from your list."); });
  note.addEventListener("change", () => { setMyEntry(unit.id, { note: note.value }); refresh(); announce("Note saved."); });
  section.append(statusLabel, select, noteLabel, note, element("p", "detail-small", "Private to this browser. Not part of the evidence database and not shared."));
  return section;
}
// Testers of a shared copy report back by email: one click opens a message that already names the site and the snapshot.
function feedbackSection(unit) {
  const section = detailSection("Your feedback", "feedback-section", { key: "feedback" });
  const mail = (subject, lines) => `mailto:${state.data.feedback_email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join("\n"))}`;
  const about = [`Site: ${unit.name}`, `Atlas id: ${unit.id}`, `Postcode: ${unit.postcode}`, `Snapshot: ${state.data.as_of}`, ...(location.protocol.startsWith("http") ? [`Link: ${siteLink(unit.id)}`] : []), ""];
  const right = element("a", "button-secondary feedback-button", "This is right");
  right.href = mail(`Atlas: correct - ${unit.name}`, [...about, "I know this site and the record looks right.", "", "How I know it (for example, I visit it, or I worked there):", ""]);
  const wrong = element("a", "button-secondary feedback-button", "Report a problem");
  wrong.href = mail(`Atlas: problem - ${unit.name}`, [...about, "What is wrong:", "", "What it should say:", "", "How I know:", ""]);
  const buttons = element("div", "feedback-buttons");
  buttons.append(right, wrong);
  section.append(element("p", "detail-small", "Know this site? Tell us whether the record is right. Each button opens an email with the site already filled in."), buttons);
  return section;
}
function missingSiteLink() {
  const link = element("a", "missing-site", "Tell us about a missing site");
  link.href = `mailto:${state.data.feedback_email}?subject=${encodeURIComponent("Atlas: missing site")}&body=${encodeURIComponent(["A site that does eye surgery is missing from the atlas.", "", "Name of the site:", "", "Town and postcode:", "", "Who runs it:", "", "How I know it does eye surgery:", "", `Snapshot: ${state.data.as_of}`, ""].join("\n"))}`;
  return link;
}
function renderDetails() {
  const panel = $("unit-details");
  panel.replaceChildren();
  const unit = state.filtered.find((item) => item.id === state.selectedId);
  if (!unit) {
    const empty = element("div", "empty-state details-empty");
    empty.append(element("strong", "", "Choose a site"), element("p", "", "Select a site in the list or on the map to see its public evidence and related satellite clinics."));
    panel.append(empty);
    return;
  }
  const back = element("button", "text-button back-to-list", "↑ Back to the list");
  back.type = "button";
  back.addEventListener("click", () => {
    const card = $("unit-list").querySelector('.unit-card[aria-pressed="true"]');
    if (card) { card.scrollIntoView({ block: "center" }); card.focus(); }
  });
  panel.append(back);
  const evidenceRows = Array.isArray(unit.evidence) ? unit.evidence : [];
  const header = element("div", "details-header");
  const tags = element("div", "details-tags");
  const checked = element("span", "detail-tag verified", "Checked against public sources");
  checked.title = "Each fact was checked by AI against the linked public page. Human sign-off is still pending.";
  tags.append(element("span", "detail-tag", unit.sector), element("span", "detail-tag", unit.nation), checked);
  if (evidenceRows.some((item) => item.field === "main_unit" && /inferr|inference/i.test(item.locator || ""))) {
    const inferred = element("span", "detail-tag inferred", "Site partly inferred");
    inferred.title = "The evidence for surgery at this site includes an inference. See the Main Unit record under Public evidence.";
    tags.append(inferred);
  }
  if (unit.surgery_scope === "eyelid_only") {
    const eyelid = element("span", "detail-tag inferred", "Eyelid surgery only");
    eyelid.title = "The only eye surgery the provider states at this site is eyelid surgery. Other eye surgery is not stated; unknown is not no.";
    tags.append(eyelid);
  }
  const heading = element("h2", "", unit.name);
  heading.tabIndex = -1;
  header.append(element("p", "details-eyebrow", "Main eye surgery site"), heading, tags);
  if (unit.group && unit.group !== unit.name) header.append(element("p", "detail-operator", `Operator: ${unit.group}`));
  if (unit.summary) header.append(element("p", "detail-description", unit.summary));
  const size = element("div", `size-summary${unit.size?.band ? ` size-${unit.size.band.toLowerCase()}` : ""}`);
  const bars = element("span", "size-icon");
  bars.setAttribute("aria-hidden", "true");
  bars.append(element("i"), element("i"), element("i"));
  const sizeText = element("div");
  const s = unit.size;
  if (!s) {
    sizeText.append(element("strong", "", "Activity: no published figure"), element("small", "", "No published activity figure for this site. Unknown is not zero."));
  } else {
    const count = s.value.toLocaleString("en-GB");
    const headline = s.minimum ? `At least ${count} cataract operations recorded in ${s.period}` : `${s.measure} in ${s.period}: ${count}${s.band ? ` (${s.band.toLowerCase()})` : ""}`;
    const note = s.metric === "ophthalmology_day_cases_and_stays" ? "Official hospital statistics. Not comparable with cataract counts, so no band."
      : s.minimum ? "National cataract audit. The figures for this site look incomplete, so no band is shown."
      : "National cataract audit. Counts cataract surgery only, not the whole eye service.";
    sizeText.append(element("strong", "", headline), element("small", "", note));
    if (s.evidence_url) sizeText.append(externalLink("Source ↗", s.evidence_url, "size-source"));
  }
  size.append(bars, sizeText);
  header.append(size);
  panel.append(header);
  const parts = { mine: myListSection(unit) };
  if (state.data.feedback_email) parts.feedback = feedbackSection(unit);
  const location = detailSection("Location & review", "", { key: "location" });
  location.append(element("p", "detail-address", [unit.address, unit.postcode].filter(Boolean).join(", ")));
  location.append(detailRow("Location precision", unit.location_precision === "hospital_site" ? "Hospital site" : unit.location_precision === "postcode_centroid" ? "Postcode centroid" : "Not recorded"));
  location.append(detailRow("Last checked", formatDate(unit.verified_on)), detailRow("Review due", formatDate(unit.review_due)));
  if (unit.area) {
    if (unit.area.nhs_region) location.append(detailRow("NHS region", unit.area.nhs_region));
    if (unit.area.health_area) location.append(detailRow(unit.area.health_area_kind || "Health area", areaName(unit.area.health_area)));
    if (unit.area.local_authority) location.append(detailRow("Council area", unit.area.local_authority));
    location.append(element("p", "detail-small", "Areas are where the postcode sits. They do not say who runs or pays for the site."));
  }
  if (unit.website) location.append(externalLink("Official website ↗", unit.website, "detail-website"));
  if (unit.location_precision === "postcode_centroid") location.append(element("p", "detail-small", "The pin is approximate; it is not a hospital entrance."));
  parts.location = location;
  const profile = Array.isArray(unit.profile) ? unit.profile : [];
  if (profile.length) {
    const about = detailSection("About this site", "profile-section", { key: "about" });
    profile.filter((p) => p.kind === "about").forEach((p) => about.append(element("p", "profile-about", p.value)));
    const facts = profile.filter((p) => ["opened", "operator", "named_after", "milestone", "theatres"].includes(p.kind));
    if (facts.length) {
      const list = element("ul", "profile-facts");
      facts.forEach((p) => {
        const item = element("li", "");
        item.append(element("span", "profile-label", p.year ? `${p.label} (${p.year})` : p.label), element("span", "profile-value", p.value));
        if (p.evidence_url) item.append(externalLink("Source ↗", p.evidence_url, "contact-source"));
        list.append(item);
      });
      about.append(list);
    }
    profile.filter((p) => p.kind === "services").forEach((p) => {
      const block = element("div", "profile-block");
      block.append(element("strong", "", p.label || "Services"), element("p", "detail-small", p.value));
      if (p.evidence_url) block.append(externalLink("Source ↗", p.evidence_url, "contact-source"));
      about.append(block);
    });
    const extras = profile.filter((p) => p.kind === "fact");
    if (extras.length) {
      const block = element("div", "profile-block");
      block.append(element("strong", "", "Other facts"));
      const list = element("ul", "satellite-list");
      extras.forEach((p) => { const li = element("li", "", p.value); if (p.evidence_url) li.append(externalLink("Source ↗", p.evidence_url)); list.append(li); });
      block.append(list);
      about.append(block);
    }
    about.append(element("p", "detail-small", "Summarised from the linked sources; check them for full detail."));
    parts.about = about;
  }
  const contacts = Array.isArray(unit.contacts) ? unit.contacts : [];
  const contactsSection = detailSection("Contacts & site information", "", { key: "contacts", count: contacts.length || undefined });
  const phones = contacts.filter((c) => c.kind !== "parking");
  if (phones.length) {
    const list = element("ul", "contact-list");
    phones.forEach((contact) => {
      const item = element("li", "");
      item.append(element("span", "contact-label", contact.label));
      const isEmail = contact.kind.endsWith("_email");
      const href = isEmail ? `mailto:${contact.value}` : `tel:${contact.value.replace(/[^0-9+]/g, "")}`;
      const link = element("a", "contact-value", contact.value); link.href = href;
      item.append(link);
      if (contact.evidence_url) item.append(externalLink("Source ↗", contact.evidence_url, "contact-source"));
      list.append(item);
    });
    contactsSection.append(list);
  }
  contacts.filter((c) => c.kind === "parking").forEach((parking) => {
    const block = element("div", "parking-block");
    block.append(element("strong", "", "Parking"), element("p", "detail-small", parking.value));
    if (parking.url || parking.evidence_url) block.append(externalLink("Parking details ↗", parking.url || parking.evidence_url, "contact-source"));
    contactsSection.append(block);
  });
  if (!contacts.length) contactsSection.append(element("p", "detail-small", "No department contacts or parking details have been checked for this site yet."));
  else contactsSection.append(element("p", "detail-small", "Department numbers and addresses from official pages. Check the source before use."));
  parts.contacts = contactsSection;
  const staff = Array.isArray(unit.staff) ? unit.staff : [];
  if (staff.length) {
    const staffSection = detailSection("Named staff", "", { key: "staff", open: false, count: staff.length });
    staffSection.append(element("p", "detail-small", "Clinical leads and consultants as the provider lists them on its own pages. Staff change; check the source before relying on a name."));
    const list = element("ul", "satellite-list staff-list");
    staff.forEach((person) => {
      const item = element("li", "");
      item.append(element("strong", "", person.name), element("div", "detail-small", [person.role, person.specialty].filter(Boolean).join(" · ")));
      if (person.email) {
        const mail = element("a", "contact-link", person.email);
        mail.href = `mailto:${person.email}`;
        item.append(mail);
      }
      if (person.evidence_url) item.append(externalLink("Source ↗", person.evidence_url, "contact-source"));
      list.append(item);
    });
    staffSection.append(list);
    parts.staff = staffSection;
  }
  const emergency = detailSection("Eye emergency service", "", { key: "emergency" });
  const eyeAELabel = unit.dedicated_eye_ae === "yes" ? "Yes" : unit.dedicated_eye_ae === "no" ? "No (provider statement)" : unit.eye_emergency_type === "urgent_eye_clinic" ? "Referral only" : unit.sector === "NHS" || unit.sector === "Public" ? "Not yet confirmed" : "None stated";
  emergency.append(detailRow("Dedicated eye A&E", eyeAELabel));
  emergency.append(detailRow("Service type", EMERGENCY_LABELS[emergencyKey(unit)]));
  if (emergencyKey(unit) === "independent_none") emergency.append(element("p", "detail-small", "Independent providers usually offer planned treatment only. No eye emergency service is described on the reviewed pages; contact the provider or use NHS services for urgent eye problems."));
  if (unit.eye_emergency_hours) {
    emergency.append(element("p", "detail-small", `Published hours: ${unit.eye_emergency_hours}`));
  } else {
    emergency.append(element("p", "detail-small", "Hours not confirmed. See the official source and any review notes below."));
  }
  if (unit.eye_emergency_access) {
    emergency.append(element("p", "detail-small", `Published access: ${unit.eye_emergency_access}`));
  }
  if (unit.eye_emergency_url) emergency.append(externalLink("Official emergency service details ↗", unit.eye_emergency_url, "detail-website"));
  const emergencyEvidence = evidenceRows.find((item) => item.field === "dedicated_eye_ae");
  if (unit.dedicated_eye_ae === "yes" || unit.dedicated_eye_ae === "no") emergency.append(detailRow("Last checked", formatDate(emergencyEvidence?.reviewed_on || unit.verified_on)));
  emergency.append(element("p", "detail-small", "Opening hours and access arrangements can change. Check the official source for current details."));
  parts.emergency = emergency;
  if (Array.isArray(unit.ratings) && unit.ratings.length) {
    const section = detailSection("Regulator rating", "rating-section", { key: "rating" });
    const whole = unit.ratings.some((r) => r.scope === "whole_hospital");
    unit.ratings.forEach((r) => {
      const old = yearsSince(r.rated_on, state.data.as_of) > 5;
      const row = detailRow(r.service === "Overall" ? "CQC overall rating" : `CQC: ${r.service}`, `${r.rating} · ${RATING_DATE_WORDS[r.date_kind] || "dated"} ${formatDate(r.rated_on)}${old ? " (over 5 years ago)" : ""}`);
      row.classList.add(`rating-${r.rating.toLowerCase().replace(/\s+/g, "-")}`);
      if (old) row.classList.add("rating-old");
      section.append(row);
    });
    section.append(element("p", "detail-small", whole
      ? "These ratings are for the whole hospital, across all its services. The Care Quality Commission does not rate eye units separately."
      : "These ratings are for this registered location as a whole."));
    section.append(externalLink("CQC page for this location ↗", unit.ratings[0].evidence_url, "detail-website"));
    parts.rating = section;
  }
  if (unit.trust_waits) {
    const w = unit.trust_waits;
    const section = detailSection("Eye waiting times (whole trust)", "waits-section", { key: "waits" });
    const month = new Date(`${w.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    if (w.waiting != null) section.append(detailRow("Waiting for eye treatment", Math.round(w.waiting).toLocaleString("en-GB")));
    if (w.within_18_weeks_percent != null) section.append(detailRow("Waiting 18 weeks or less", `${w.within_18_weeks_percent.toFixed(1)}%`));
    if (w.median_weeks != null) section.append(detailRow("Median wait so far", `${w.median_weeks.toFixed(1)} weeks`));
    if (w.over_52_weeks != null) section.append(detailRow("Waiting over 52 weeks", Math.round(w.over_52_weeks).toLocaleString("en-GB")));
    section.append(element("p", "detail-small", `Trust-wide: these figures are for ${w.trust} as a whole${w.sites > 1 ? `, across all its sites (${w.sites} in this atlas)` : ""}, not for this site alone. NHS England referral-to-treatment statistics for ophthalmology, ${month}: people still waiting at the end of the month.`));
    if (w.evidence_url) section.append(externalLink("NHS England waiting times \u2197", w.evidence_url, "detail-website"));
    parts.waits = section;
  }
  const outstanding = (state.data.tasks || []).filter(task => task.unit_id === unit.id && task.status !== "done");
  if (outstanding.length) {
    const review = detailSection("Needs further review", "", { key: "review", count: outstanding.length });
    outstanding.forEach(task => {
      review.append(element("strong", "detail-small", task.title));
      review.append(element("p", "detail-small", task.notes));
    });
    parts.review = review;
  }
  const satelliteCount = Array.isArray(unit.satellites) ? unit.satellites.length : 0;
  const satellites = detailSection("Satellite clinics", "", { key: "satellites", open: satelliteCount <= 4, count: satelliteCount || undefined });
  if (satelliteCount) {
    satellites.append(element("p", "detail-small", "Included under this main site. Shown as small pins when selected or when Satellite clinics is switched on."));
    if (state.map && unit.satellites.some((s) => typeof s.latitude === "number")) {
      const focus = element("button", "button-secondary focus-button", state.focusId === unit.id ? "Show all sites" : "Show only this site and its satellites");
      focus.type = "button";
      focus.addEventListener("click", () => (state.focusId === unit.id ? showAllSites() : focusUnit(unit.id)));
      satellites.append(focus);
    }
    const list = element("ul", "satellite-list");
    unit.satellites.forEach((satellite) => {
      const item = element("li", "", satellite.name);
      if (/inferred/i.test(satellite.location_note || "")) item.append(element("span", "detail-tag inferred inline-tag", "Venue inferred"));
      if (satellite.address || satellite.postcode) item.append(element("div", "detail-small", [satellite.address, satellite.postcode].filter(Boolean).join(", ")));
      if (typeof satellite.latitude === "number" && state.map) {
        const show = element("button", "text-button satellite-show", "Show on map");
        show.type = "button";
        show.addEventListener("click", () => state.map.setView([satellite.latitude, satellite.longitude], 13, { animate: !reducedMotion() }));
        item.append(show);
      }
      if (satellite.evidence_url) item.append(externalLink("Evidence ↗", satellite.evidence_url));
      if (satellite.relationship_evidence_url) item.append(externalLink("Parent relationship ↗", satellite.relationship_evidence_url));
      if (satellite.relationship_note) item.append(element("p", "detail-small", satellite.relationship_note));
      if (satellite.location_precision === "street") item.append(element("p", "detail-small", "Map position is the street, not the building."));
      if (satellite.reviewed_on) item.append(element("div", "detail-small", `Reviewed ${formatDate(satellite.reviewed_on)}`));
      list.append(item);
    });
    satellites.append(list);
  } else {
    satellites.append(element("p", "detail-small", "No satellite relationships have been checked for this site. This does not establish that there are none."));
  }
  parts.satellites = satellites;
  if (Array.isArray(unit.providers_on_site) && unit.providers_on_site.length) {
    const onSite = detailSection("Other providers on site", "", { key: "onSite", count: unit.providers_on_site.length });
    onSite.append(element("p", "detail-small", "Other eye services that operate inside this site, such as a private wing or an NHS-funded independent service. No separate map pins."));
    const list = element("ul", "satellite-list");
    unit.providers_on_site.forEach((provider) => {
      const item = element("li", "", provider.name);
      if (provider.evidence_url) item.append(externalLink("Evidence ↗", provider.evidence_url));
      list.append(item);
    });
    onSite.append(list);
    parts.onSite = onSite;
  }
  if (Array.isArray(unit.identifiers) && unit.identifiers.length) {
    const ids = detailSection("Official identifiers", "", { key: "ids" });
    const list = element("ul", "satellite-list");
    unit.identifiers.forEach((id) => {
      const item = element("li", "", `${id.label}: ${id.code}${id.note ? ` (${id.note})` : ""}`);
      if (id.evidence_url) item.append(externalLink("Register ↗", id.evidence_url));
      list.append(item);
    });
    ids.append(list);
    parts.ids = ids;
  }
  const evidence = detailSection("Public evidence", "evidence-section", { key: "evidence", open: false, count: evidenceRows.length });
  const evidenceList = element("div", "evidence-list");
  evidenceRows.forEach((item) => {
    const record = element("div", "evidence-item");
    record.append(element("div", "evidence-field", readable(item.field || "Evidence")), externalLink(item.source_title || "View source ↗", item.url));
    if (item.locator) record.append(element("p", "", item.locator));
    if (item.method) record.append(element("p", "", `Review method: ${readable(item.method)}`));
    if (item.value !== undefined && item.value !== null) record.append(element("p", "", `Recorded: ${typeof item.value === "object" ? JSON.stringify(item.value) : item.value}`));
    record.append(element("p", "", `Checked ${formatDate(item.reviewed_on)}`));
    evidenceList.append(record);
  });
  evidence.append(evidenceList);
  if (!evidenceRows.length) evidence.append(element("p", "detail-small", "No evidence has been attached to this record."));
  parts.evidence = evidence;
  ["mine", "feedback", "location", "emergency", "contacts", "about", "rating", "waits", "review", "satellites", "staff", "onSite", "ids", "evidence"].forEach((key) => { if (parts[key]) panel.append(parts[key]); });
}
function renderResearch() {
  const tasks = state.data.tasks;
  const summary = $("research-summary");
  summary.replaceChildren();
  const statuses = tasks.reduce((result, task) => { const key = task.status || "Unspecified"; result[key] = (result[key] || 0) + 1; return result; }, {});
  for (const [status, count] of Object.entries(statuses)) {
    const chip = element("div", "summary-chip"); chip.append(element("strong", "", count), document.createTextNode(readable(status))); summary.append(chip);
  }
  const list = $("task-list");
  list.replaceChildren();
  if (!tasks.length) list.append(element("p", "empty-state", "No research tasks have been recorded yet."));
  const order = { open: 0, in_progress: 1, blocked: 2, done: 3 };
  [...tasks].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9)).forEach((task) => {
    const card = element("article", `task-card ${task.status === "done" ? "task-done" : ""}`.trim());
    const top = element("div", "task-card-top");
    top.append(element("span", "", task.nation || "UK-wide"), element("span", "priority-tag", `${task.priority || "Normal"} priority`));
    const footer = element("div", "task-card-footer");
    footer.append(element("span", "task-status", readable(task.status)), element("span", "", task.id));
    card.append(top, element("h3", "", task.title), element("p", "", task.notes || "No additional research notes."), footer);
    list.append(card);
  });
}
// The register holds thousands of sources, so it is built only when its tab is opened, a page at a time.
function renderSources() {
  const query = $("source-search").value.trim().toLocaleLowerCase("en-GB");
  const matches = state.data.sources.filter((source) => !query || `${source.title} ${source.publisher} ${source.url}`.toLocaleLowerCase("en-GB").includes(query));
  const list = $("source-list");
  list.replaceChildren();
  if (!matches.length) list.append(element("p", "empty-state", "No sources match."));
  matches.slice(0, state.sourcesShown).forEach((source) => {
    const card = element("article", "source-card");
    const top = element("div", "source-card-top");
    top.append(element("span", "source-kind", readable(source.kind)), element("span", "", listValue(source.nations)));
    card.append(top, element("h3", "", source.title), element("p", "source-publisher", source.publisher), element("p", "source-notes", source.notes || ""));
    const facts = element("div", "source-facts");
    [["Status", readable(source.status)], ["Reuse / licence", readable(source.licence_status)], ["Last accessed", formatDate(source.accessed_on)]].forEach(([label, value]) => {
      const fact = element("div", "", label); fact.append(element("strong", "", value)); facts.append(fact);
    });
    const actions = element("div", "source-actions");
    actions.append(externalLink("Open source ↗", source.url));
    if (source.licence_url) actions.append(externalLink("Reuse terms ↗", source.licence_url));
    card.append(facts, actions);
    list.append(card);
  });
  const shown = Math.min(state.sourcesShown, matches.length);
  $("source-shown").textContent = `Showing ${shown.toLocaleString("en-GB")} of ${matches.length.toLocaleString("en-GB")} ${query ? "matching " : ""}sources`;
  $("source-more").hidden = shown >= matches.length;
}
function activateTab(name) {
  document.querySelectorAll("[data-tab]").forEach((tab) => {
    const selected = tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1;
    $(`panel-${tab.dataset.tab}`).hidden = !selected;
  });
  if (!state.data) return;
  if (name === "research" && !state.rendered.research) { state.rendered.research = true; renderResearch(); }
  if (name === "sources" && !state.rendered.sources) { state.rendered.sources = true; renderSources(); }
  if (name === "atlas" && state.map) requestAnimationFrame(() => state.map.invalidateSize());
}

// ---- CSV export and My list import ----
const csvCell = (value) => {
  let text = String(value ?? "");
  if (typeof value === "string" && (/^[\s﻿]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text))) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};
function exportCSV() {
  if (!state.filtered.length) return;
  const columns = ["id", "name", "nation", "nhs_region", "health_area", "local_authority", "sector", "surgery_scope", "group", "city", "address", "postcode", "latitude", "longitude", "location_precision", "status", "verified_on", "review_due", "size_label", "size_measure", "size_value", "size_period", "cqc_rating", "cqc_rating_date", "dedicated_eye_ae", "eye_emergency_type", "eye_emergency_hours", "eye_emergency_access", "eye_emergency_url", "website"];
  const contactKinds = ["switchboard", "eye_department_phone", "eye_department_email", "eye_emergency_phone", "appointments_phone", "ebme_phone", "ebme_email", "medical_physics_phone", "procurement_email", "general_email", "parking"];
  const contactValue = (unit, kind) => (unit.contacts || []).filter((c) => c.kind === kind).map((c) => c.value).join(" | ");
  const aboutText = (unit) => (unit.profile || []).filter((p) => p.kind === "about").map((p) => p.value).join(" ");
  const row = (unit) => {
    const flat = { ...unit, nhs_region: unit.area?.nhs_region ?? null, health_area: unit.area?.health_area ?? null, local_authority: unit.area?.local_authority ?? null, cqc_rating: overallRating(unit)?.rating ?? null, cqc_rating_date: overallRating(unit)?.rated_on ?? null, size_measure: unit.size?.measure ?? null, size_value: unit.size?.value ?? null, size_period: unit.size?.period ?? null };
    const entry = state.myList[unit.id] || {};
    return ["Yes", ...columns.map((column) => flat[column]),
      (unit.identifiers || []).map((id) => `${id.system}:${id.code}`).join("; "),
      ...contactKinds.map((kind) => contactValue(unit, kind)), aboutText(unit),
      [...new Set((unit.evidence || []).map((item) => item.url).filter(Boolean))].join(" | "),
      entry.status ? MY_STATUSES[entry.status] : "", entry.note || ""];
  };
  const lines = [["partial_coverage", ...columns, "identifiers", ...contactKinds, "about", "evidence_urls", "my_status", "my_note"].map(csvCell).join(",")];
  state.filtered.forEach((unit) => lines.push(row(unit).map(csvCell).join(",")));
  const blob = new Blob(["﻿", lines.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = element("a"); link.href = url; link.download = `uk-ophthalmology-atlas-${state.data.as_of || "export"}.csv`;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce(`Exported ${state.filtered.length} sites to CSV.`);
}
function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const source = text.replace(/^﻿/, "");
  const endRow = () => { row.push(cell); cell = ""; if (row.some((value) => value.trim() !== "")) rows.push(row); row = []; };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && source[i + 1] === "\n") i += 1; endRow(); }
    else cell += ch;
  }
  endRow();
  return rows;
}
const compactCode = (value) => String(value || "").toLowerCase().replace(/\s+/g, "");
const nameWords = (value) => new Set(String(value || "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !["the", "and", "hospital", "clinic", "centre", "eye"].includes(word)));
// When several sites share a postcode, the row's own site name decides between them if it clearly points at one.
function closestByName(units, name) {
  const wanted = nameWords(name);
  if (!wanted.size) return null;
  const scored = units.map((unit) => [[...nameWords(unit.name)].filter((word) => wanted.has(word)).length, unit]).sort((a, b) => b[0] - a[0]);
  return scored[0][0] > 0 && (scored.length === 1 || scored[0][0] > scored[1][0]) ? scored[0][1] : null;
}
// Match a company's own site list to atlas sites by atlas id, then official identifier, then a postcode held by one site only.
function importMyList(text) {
  const rows = parseCSV(text);
  if (rows.length < 2) return "That file has no rows under its header.";
  const header = rows[0].map((name) => name.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const column = (...names) => header.findIndex((name) => names.includes(name));
  const cols = { id: column("id", "atlas_id"), code: column("identifier", "identifiers", "code", "cqc", "cqc_location", "ods", "ods_site"), postcode: column("postcode", "post_code"), name: column("name", "site", "site_name", "hospital", "account"), status: column("my_status", "status"), note: column("my_note", "note", "notes") };
  if (cols.id < 0 && cols.code < 0 && cols.postcode < 0) return "The file needs a column called postcode, identifier or id.";
  const byId = new Map(), byCode = new Map(), byPostcode = new Map(), bySatellitePostcode = new Map();
  state.data.units.forEach((unit) => {
    byId.set(unit.id, unit);
    (unit.identifiers || []).forEach((id) => byCode.set(compactCode(id.code), unit));
    const key = compactCode(unit.postcode);
    byPostcode.set(key, [...(byPostcode.get(key) || []), unit]);
    (unit.satellites || []).forEach((satellite) => {
      const satelliteKey = compactCode(satellite.postcode);
      if (satelliteKey) bySatellitePostcode.set(satelliteKey, [...new Set([...(bySatellitePostcode.get(satelliteKey) || []), unit])]);
    });
  });
  state.unmatched = [];
  const skip = (row, reason) => state.unmatched.push({ cells: row, reason });
  const statusKeys = new Map(Object.entries(MY_STATUSES).flatMap(([key, label]) => [[key, key], [label.toLowerCase().replace(/[\s-]+/g, "_"), key]]));
  const clean = (value) => String(value ?? "").trim().replace(/^'(?=[=+\-@])/, "");
  let matched = 0, viaSatellite = 0;
  rows.slice(1).forEach((row) => {
    const cell = (index) => index >= 0 ? clean(row[index]) : "";
    let unit = byId.get(cell(cols.id));
    if (!unit) unit = cell(cols.code).split(";").map((part) => byCode.get(compactCode(part.includes(":") ? part.split(":").pop() : part))).find(Boolean);
    let satelliteMatch = false;
    if (!unit && cell(cols.postcode)) {
      const key = compactCode(cell(cols.postcode));
      let found = byPostcode.get(key) || [];
      if (!found.length) { found = bySatellitePostcode.get(key) || []; satelliteMatch = found.length > 0; }
      unit = found.length === 1 ? found[0] : found.length > 1 ? closestByName(found, cell(cols.name)) : null;
      if (!unit && found.length > 1) { skip(row, `${satelliteMatch ? `This is a satellite clinic's postcode, and ${found.length} main sites run clinics there` : `${found.length} sites share this postcode`} (${found.map((item) => item.name).join("; ")}). Add the site's name or identifier.`); return; }
    }
    if (!unit) { skip(row, "No atlas site has this postcode, identifier or id."); return; }
    const rawStatus = cell(cols.status).toLowerCase().replace(/[\s-]+/g, "_");
    const status = rawStatus ? statusKeys.get(rawStatus) : "customer";
    if (!status) { skip(row, `Status "${cell(cols.status)}" was not recognised. Use Customer, Prospect, Follow up or Not relevant.`); return; }
    const note = cols.note >= 0 ? cell(cols.note) : state.myList[unit.id]?.note || "";
    setMyEntry(unit.id, { status, note: satelliteMatch && !note ? "Matched by a satellite clinic's postcode." : note });
    matched += 1;
    if (satelliteMatch) viaSatellite += 1;
  });
  state.unmatchedHeader = rows[0];
  const total = rows.length - 1;
  const parts = [`${matched} of ${total} ${total === 1 ? "row" : "rows"} matched a site and ${matched === 1 ? "is" : "are"} now on your list`];
  if (viaSatellite) parts.push(`${viaSatellite} of those matched a satellite clinic and went on its main site`);
  if (state.unmatched.length) parts.push(`${state.unmatched.length} did not match and are listed below`);
  return `${parts.join("; ")}. Rows with no status were marked as Customer.`;
}
function downloadCSV(filename, rows) {
  const blob = new Blob(["\uFEFF", rows.map((row) => row.map(csvCell).join(",")).join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = element("a"); link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function renderMyDialog(message) {
  const entries = Object.entries(state.myList);
  const counts = entries.reduce((result, [, entry]) => { const key = entry.status || "note"; result[key] = (result[key] || 0) + 1; return result; }, {});
  const breakdown = [...Object.entries(MY_STATUSES).filter(([key]) => counts[key]).map(([key, label]) => `${counts[key]} ${label}`), ...(counts.note ? [`${counts.note} with a note only`] : [])];
  $("my-summary").textContent = entries.length ? `${entries.length} ${entries.length === 1 ? "site is" : "sites are"} on your list: ${breakdown.join(", ")}.` : "Your list is empty.";
  $("my-export").disabled = $("my-clear").disabled = !entries.length;
  if (message !== undefined) { $("my-list-message").textContent = message; $("my-list-message").hidden = !message; }
  const box = $("my-unmatched");
  box.replaceChildren();
  box.hidden = !state.unmatched.length;
  if (state.unmatched.length) {
    box.append(element("h3", "", `${state.unmatched.length} ${state.unmatched.length === 1 ? "row" : "rows"} did not match`));
    const list = element("ul", "");
    state.unmatched.slice(0, 40).forEach((item) => {
      const line = element("li", "");
      line.append(element("strong", "", item.cells.filter((cell) => cell.trim()).slice(0, 3).join(", ") || "(empty row)"), element("span", "", item.reason));
      list.append(line);
    });
    box.append(list);
    if (state.unmatched.length > 40) box.append(element("p", "", `And ${state.unmatched.length - 40} more.`));
    const save = element("button", "button-secondary", "Download the unmatched rows");
    save.type = "button";
    save.addEventListener("click", () => downloadCSV("atlas-unmatched-rows.csv", [[...state.unmatchedHeader, "why_not_matched"], ...state.unmatched.map((item) => [...item.cells, item.reason])]));
    box.append(save);
  }
}
function templateRows() {
  const examples = state.data.units.filter((unit) => (unit.identifiers || []).length).slice(0, 3);
  const statuses = ["Customer", "Prospect", "Follow up"];
  return [["postcode", "identifier", "name", "status", "note"],
    ...examples.map((unit, index) => [unit.postcode, unit.identifiers[0].code, unit.name, statuses[index], index === 0 ? "Example row: replace with your own sites" : ""])];
}
function exportMyList() {
  const byId = new Map(state.data.units.map((unit) => [unit.id, unit]));
  const rows = Object.entries(state.myList).map(([id, entry]) => {
    const unit = byId.get(id);
    return [id, unit?.name || "(no longer in the atlas)", unit?.postcode || "", (unit?.identifiers || []).map((item) => `${item.system}:${item.code}`).join("; "), entry.status ? MY_STATUSES[entry.status] : "", entry.note || "", entry.updated || ""];
  });
  downloadCSV(`my-atlas-list-${state.data.as_of || "export"}.csv`, [["id", "name", "postcode", "identifiers", "status", "note", "updated"], ...rows]);
}

["search"].forEach((id) => $(id).addEventListener("input", () => applyFilters()));
$("nation").addEventListener("change", fillAreaFilter);
["nation", "area", "sector", "eye-ae", "size", "group", "my-filter", "sort", "in-view", "hide-eyelid"].forEach((id) => $(id).addEventListener("change", () => applyFilters()));
window.addEventListener("hashchange", () => {
  const unit = siteFromLink();
  if (!unit || unit.id === state.selectedId) return;
  if (!state.filtered.some((item) => item.id === unit.id)) resetFilters();
  selectUnit(unit.id, true);
});
$("colour-by").addEventListener("change", renderMarkers);
$("clear-filters").addEventListener("click", resetFilters);
$("unit-list").addEventListener("keydown", directoryKeys);
$("export").addEventListener("click", exportCSV);
$("my-import").addEventListener("click", () => { if (state.data) { renderMyDialog(); $("my-dialog").showModal(); } });
$("my-close").addEventListener("click", () => $("my-dialog").close());
$("my-choose").addEventListener("click", () => $("my-import-file").click());
$("my-template").addEventListener("click", () => downloadCSV("atlas-my-list-template.csv", templateRows()));
$("my-export").addEventListener("click", exportMyList);
$("my-clear").addEventListener("click", () => {
  const count = Object.keys(state.myList).length;
  if (!count || !window.confirm(`Remove all ${count} sites from your list? Your notes will be deleted. This cannot be undone.`)) return;
  state.myList = {};
  state.unmatched = [];
  saveMyList();
  renderMyDialog("Your list has been emptied.");
  applyFilters();
});
$("my-import-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || !state.data) return;
  let message;
  try { message = importMyList(await file.text()); } catch { state.unmatched = []; message = "That file could not be read as CSV."; }
  renderMyDialog(message);
  announce(message);
  applyFilters();
});
$("retry").addEventListener("click", () => loadAtlas());
$("unlock").addEventListener("submit", (event) => { event.preventDefault(); const field = $("unlock-password"); const value = field.value; field.value = ""; loadAtlas(value); });
$("show-all").addEventListener("click", showAllSites);
$("show-satellites").addEventListener("change", (event) => { state.showSatellites = event.target.checked; renderSatellites(); });
$("uk-view").addEventListener("click", () => state.map?.fitBounds(ukBounds, { padding: [15, 45], animate: false }));
$("fit-results").addEventListener("click", () => {
  const points = state.filtered.filter(hasCoordinates).map((unit) => [unit.latitude, unit.longitude]);
  if (points.length && state.map) state.map.fitBounds(points, { padding: [45, 65], maxZoom: 12, animate: false });
});
$("source-search").addEventListener("input", () => { state.sourcesShown = 100; renderSources(); });
$("source-more").addEventListener("click", () => { state.sourcesShown += 100; renderSources(); });
const tabs = [...document.querySelectorAll("[data-tab]")];
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => activateTab(tab.dataset.tab));
  tab.addEventListener("keydown", (event) => {
    let next = null;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = tabs.length - 1;
    if (next !== null) { event.preventDefault(); tabs[next].focus(); activateTab(tabs[next].dataset.tab); }
  });
});
loadAtlas();
