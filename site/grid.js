/* Aus Air Watch: National Electricity Market tab. Live data refreshed every 5 minutes. */
(() => {
  "use strict";

  const FUELS = {
    coal_black: { label: "Black coal", color: "#7d766e" },
    coal_brown: { label: "Brown coal", color: "#a4693f" },
    gas: { label: "Gas", color: "#e8885a" },
    liquid: { label: "Diesel & oil", color: "#c94c4c" },
    bio: { label: "Bioenergy", color: "#8bb04a" },
    hydro: { label: "Hydro", color: "#4a90d0" },
    wind: { label: "Wind", color: "#3fae8c" },
    solar: { label: "Solar farms", color: "#f3cf4b" },
    rooftop: { label: "Rooftop solar", color: "#f8e6a0" },
    battery: { label: "Battery", color: "#9b7be0" },
    other: { label: "Other", color: "#7d8a86" },
  };
  const ORDER = Object.keys(FUELS);
  const FOSSIL = new Set(["coal_black", "coal_brown", "gas", "liquid"]);
  const RNAME = { QLD1: "Queensland", NSW1: "NSW & ACT", VIC1: "Victoria", SA1: "South Australia", TAS1: "Tasmania", WEM: "Western Australia" };
  const RSHORT = { QLD1: "QLD", NSW1: "NSW", VIC1: "VIC", SA1: "SA", TAS1: "TAS", WEM: "WA" };
  const RVIEW = {
    QLD1: { center: [147, -23], zoom: 4.4 }, NSW1: { center: [148.5, -32.8], zoom: 5.1 }, VIC1: { center: [145, -37], zoom: 5.8 },
    SA1: { center: [137.5, -33.5], zoom: 5 }, TAS1: { center: [146.6, -42], zoom: 6.4 }, WEM: { center: [116.6, -31.8], zoom: 5.6 },
  };
  // Endpoints for drawing each interconnector, listed [first region, second region] as in the AEMO ID
  // side: which side of the line its label sits on
  const IC = {
    "NSW1-QLD1": { first: "NSW1", line: [[151.0, -30.7], [151.35, -27.5]], side: "right" },
    "N-Q-MNSP1": { first: "NSW1", line: [[153.1, -29.7], [153.45, -28.1]], side: "left" },
    "VIC1-NSW1": { first: "VIC1", line: [[146.3, -36.8], [147.6, -34.8]], side: "left" },
    "V-SA": { first: "VIC1", line: [[142.4, -38.0], [140.2, -36.7]], side: "right" },
    "V-S-MNSP1": { first: "VIC1", line: [[142.6, -34.7], [140.3, -34.2]], side: "right" },
    "T-V-MNSP1": { first: "TAS1", line: [[146.8, -41.1], [146.6, -38.8]], side: "left" },
  };

  const host = location.hostname;
  const BASE = host.endsWith("github.io")
    ? `https://raw.githubusercontent.com/${host.split(".")[0]}/${location.pathname.split("/")[1]}/live/`
    : "data/";

  const S = { nem: null, stations: [], chartRegion: "nem", fossilOnly: false, markers: [], planes: null, planesOn: false };
  const $ = (id) => document.getElementById(id);
  let A; // shared helpers from app.js

  const fmt = (n, dp = 0) => (n == null ? "–" : Number(n).toLocaleString("en-AU", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
  const money = (n) => (n == null ? "–" : (n < 0 ? "−$" : "$") + fmt(Math.abs(n), Math.abs(n) >= 1000 ? 0 : 2));

  async function getJSON(name) {
    const r = await fetch(`${BASE}${name}.json?t=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`${name}: ${r.status}`);
    return r.json();
  }

  async function refresh() {
    try {
      const [nem, st] = await Promise.all([getJSON("nem"), getJSON("nem_stations")]);
      const changed = !S.nem || S.nem.interval !== nem.interval;
      S.nem = nem;
      S.stations = st.stations || [];
      if (changed) render();
      else renderUpdated();
    } catch (e) {
      console.warn("NEM data unavailable", e);
      $("nemUpdated").textContent = "Live grid data is unavailable right now. It will retry in a couple of minutes.";
    }
  }

  // ---------- map ----------
  function addLayers() {
    const map = A.map;
    map.addSource("stations", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const r = ["interpolate", ["linear"], ["sqrt", ["max", ["get", "mw"], 0]], 0, 2, 10, 4, 25, 9, 45, 17];
    const fuelColor = ["match", ["get", "fuel"], ...ORDER.flatMap((k) => [k, FUELS[k].color]), FUELS.other.color];
    const before = A.before;
    map.addLayer({ id: "stations-smoke", type: "circle", source: "stations", filter: [">", ["get", "co2"], 1],
      paint: { "circle-radius": ["*", r, 2.2], "circle-color": "#c9b8a6", "circle-blur": 1,
        "circle-opacity": ["interpolate", ["linear"], ["get", "co2"], 0, 0, 1500, 0.35] } }, before);
    map.addLayer({ id: "stations", type: "circle", source: "stations",
      paint: { "circle-radius": r, "circle-color": fuelColor, "circle-opacity": 0.9,
        "circle-stroke-color": "#0b1214", "circle-stroke-width": 1 } }, before);
    if (before) map.addLayer({ id: "stations-labels", type: "symbol", source: "stations", minzoom: 7,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-offset": [0, 1.2], "text-anchor": "top", "text-optional": true },
      paint: { "text-color": "#e3d3bf", "text-halo-color": "#0b1214", "text-halo-width": 1.4 } });

    // Aircraft (OpenSky), drawn only when switched on
    map.addSource("aircraft", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "aircraft", type: "circle", source: "aircraft", layout: { visibility: "none" },
      paint: { "circle-radius": ["match", ["get", "cls"], "jet", 3.2, "regional", 2.6, 1.8],
        "circle-color": ["match", ["get", "cls"], "jet", "#f2f6f4", "regional", "#b9c7ff", "#7d8a86"],
        "circle-stroke-color": "#0b1214", "circle-stroke-width": 0.8 } });

    map.addSource("flows", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({ id: "flows", type: "line", source: "flows", filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round" },
      paint: { "line-color": ["case", ["get", "tight"], "#e04a3f", "#e3a857"],
        "line-width": ["interpolate", ["linear"], ["get", "mw"], 0, 1.5, 1000, 7], "line-opacity": 0.9 } }, before);
    map.addLayer({ id: "flows-arrow", type: "fill", source: "flows", filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": ["case", ["get", "tight"], "#e04a3f", "#e3a857"] } }, before);

    for (const [k, v] of Object.entries({ stations: ["stations", "stations-smoke", "stations-labels"], flows: ["flows", "flows-arrow"], aircraft: ["aircraft"] })) A.GROUPS[k] = v;

    map.on("mouseenter", "stations", () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", "stations", () => (map.getCanvas().style.cursor = ""));
    map.on("mouseenter", "aircraft", () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", "aircraft", () => (map.getCanvas().style.cursor = ""));
    map.on("click", "aircraft", (e) => planePopup(e.features[0]));
    map.on("click", "stations", (e) => {
      const f = e.features[0];
      stationPopup(S.stations[f.properties.i], f.geometry.coordinates);
    });

    // start hidden unless the grid tab is open
    const on = A.state.tab === "grid";
    for (const id of ["stations", "stations-smoke", "stations-labels", "flows", "flows-arrow"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }

  function renderMap() {
    const map = A.map;
    if (!map.getSource("stations")) return;
    const feats = [];
    S.stations.forEach((s, i) => {
      if (s.lat == null || s.mw <= 0.5) return;
      if (S.fossilOnly && !FOSSIL.has(s.fuel)) return;
      feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] }, properties: { i, mw: s.mw, co2: s.co2, fuel: s.fuel, name: s.name } });
    });
    // big stations on top
    feats.sort((a, b) => a.properties.mw - b.properties.mw);
    map.getSource("stations").setData({ type: "FeatureCollection", features: feats });

    // interconnectors: line + arrowhead + label
    const fl = [];
    S.markers.forEach((m) => m.remove());
    S.markers = [];
    for (const f of S.nem.interconnectors || []) {
      const ic = IC[f.id];
      if (!ic) continue;
      const [a, b] = f.from === ic.first ? ic.line : [ic.line[1], ic.line[0]];
      const tight = f.limit ? f.mw / f.limit > 0.9 : false;
      const props = { mw: f.mw, tight };
      fl.push({ type: "Feature", geometry: { type: "LineString", coordinates: [a, b] }, properties: props });
      if (f.mw >= 1) fl.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [arrowHead(a, b, 0.45)] }, properties: props });
      const node = A.el("div", { class: "flow-label" + (tight ? " tight" : ""), title: `${f.name}: ${RSHORT[f.from]} → ${RSHORT[f.to]}` },
        `${f.name} ${fmt(f.mw)} MW`);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const m = new maplibregl.Marker({ element: node, anchor: ic.side, offset: [ic.side === "left" ? 10 : -10, 0] }).setLngLat(mid);
      S.markers.push(m);
    }
    map.getSource("flows").setData({ type: "FeatureCollection", features: fl });
    showMarkers(A.state.tab === "grid" && $("tab-grid").querySelector('[data-layer="flows"]').checked);
  }

  function showMarkers(on) {
    S.markers.forEach((m) => (on ? m.addTo(A.map) : m.remove()));
  }

  function arrowHead(a, b, size) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const tip = b, base = [b[0] - ux * size, b[1] - uy * size];
    const px = -uy * size * 0.6, py = ux * size * 0.6;
    return [tip, [base[0] + px, base[1] + py], [base[0] - px, base[1] - py], tip];
  }

  // ---------- panel ----------
  function render() {
    const n = S.nem;
    if (!n) return;
    const g = n.nem;
    $("nemCo2").textContent = fmt(g.co2_t_per_h);
    const wa = n.wa?.co2_t_per_h;
    $("nemCo2Sub").textContent = `East-coast grid (NEM) · ≈ ${fmt(g.co2_t_per_h * 24 / 1000, 0)} kt a day at this rate${wa ? ` · WA's grid adds ${fmt(wa)} t/h` : ""}`;
    $("nemInt").textContent = fmt(g.intensity);
    $("nemIntSub").textContent = g.cdeii_official ? `AEMO official, week of ${new Date(n.cdeii_week).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}: ${fmt(g.cdeii_official)}` : "";
    $("nemRen").textContent = g.renewable_pct == null ? "–" : `${fmt(g.renewable_pct, 1)}%`;
    const roof = g.mix.rooftop || 0;
    $("nemRenSub").textContent = `incl. ${fmt(roof)} MW rooftop solar`;
    $("nemPrice").textContent = money(g.price);
    $("nemDemand").textContent = fmt(g.demand);
    $("nemGenSub").textContent = `generating ${fmt(g.generation)} MW`;

    mixBar($("nemMix"), g.mix);
    const legend = $("nemMixLegend");
    legend.replaceChildren();
    const total = Object.entries(g.mix).filter(([k]) => FUELS[k]).reduce((s, [, v]) => s + Math.max(v, 0), 0);
    for (const k of ORDER) {
      const v = g.mix[k];
      if (!v || v < 1) continue;
      legend.append(A.el("li", {}, A.el("i", { style: `background:${FUELS[k].color}` }), FUELS[k].label,
        A.el("b", {}, fmt(v)), A.el("em", {}, `${Math.round((v / total) * 100)}%`)));
    }
    const charging = -(g.mix.battery_charging || 0), pumping = -(g.mix.pumping || 0);
    $("mixHint").textContent = charging + pumping >= 1 ? `NEM, MW · ${fmt(charging + pumping)} MW charging storage` : "NEM, MW";

    renderRegions();
    renderForecast();
    renderFcas();
    renderTransport();
    if (S.planesOn) loadPlanes();
    renderFlows();
    renderEmitters();
    renderCharts();
    renderUpdated();
    renderMap();
  }

  function mixBar(node, mix) {
    node.replaceChildren();
    const total = ORDER.reduce((s, k) => s + Math.max(mix[k] || 0, 0), 0) || 1;
    for (const k of ORDER) {
      const v = mix[k];
      if (!v || v <= 0) continue;
      node.append(A.el("span", { style: `width:${(v / total) * 100}%;background:${FUELS[k].color}`, title: `${FUELS[k].label}: ${fmt(v)} MW` }));
    }
  }

  function renderRegions() {
    const box = $("regions");
    box.replaceChildren();
    for (const id of ["QLD1", "NSW1", "VIC1", "SA1", "TAS1"]) {
      const r = S.nem.regions[id];
      if (!r) continue;
      const cls = r.price < 0 ? " neg" : r.price > 300 ? " high" : "";
      const exp = r.net_interchange;
      const bar = A.el("div", { class: "mixbar" });
      mixBar(bar, r.mix);
      box.append(A.el("button", { type: "button", class: "region", "data-id": id, "aria-pressed": String(S.chartRegion === id),
        onclick: () => { S.chartRegion = S.chartRegion === id ? "nem" : id; renderCharts(); renderForecast(); renderFcas(); A.map.flyTo({ ...RVIEW[id], essential: true }); } },
        A.el("span", { class: "rname" }, RNAME[id]),
        A.el("span", { class: "rprice" + cls }, money(r.price)),
        bar,
        A.el("span", { class: "rstats" },
          A.el("span", {}, A.el("b", {}, fmt(r.intensity)), " kg/MWh"),
          A.el("span", {}, A.el("b", {}, `${fmt(r.renewable_pct, 0)}%`), " renewable"),
          A.el("span", {}, A.el("b", {}, fmt(r.co2_t_per_h)), " t CO₂/h"),
          A.el("span", {}, A.el("b", {}, fmt(r.demand)), " MW demand"),
          A.el("span", {}, exp >= 0 ? "exporting " : "importing ", A.el("b", {}, fmt(Math.abs(exp))), " MW"),
          r.cdeii_official != null ? A.el("span", {}, "official ", A.el("b", {}, fmt(r.cdeii_official)), " kg/MWh") : null)));
    }
    const w = S.nem.wa;
    if (w) {
      const bar = A.el("div", { class: "mixbar" });
      mixBar(bar, w.mix);
      box.append(A.el("button", { type: "button", class: "region region-wa", "data-id": "WEM", "aria-pressed": String(S.chartRegion === "WEM"),
        onclick: () => { S.chartRegion = S.chartRegion === "WEM" ? "nem" : "WEM"; renderCharts(); renderForecast(); renderFcas(); A.map.flyTo({ ...RVIEW.WEM, essential: true }); } },
        A.el("span", { class: "rname" }, RNAME.WEM, A.el("small", {}, " separate grid")),
        A.el("span", { class: "rprice" + (w.price < 0 ? " neg" : w.price > 300 ? " high" : "") }, money(w.price)),
        bar,
        A.el("span", { class: "rstats" },
          A.el("span", {}, A.el("b", {}, fmt(w.intensity)), " kg/MWh"),
          A.el("span", {}, A.el("b", {}, `${fmt(w.renewable_pct, 0)}%`), " renewable*"),
          A.el("span", {}, A.el("b", {}, fmt(w.co2_t_per_h)), " t CO₂/h"),
          A.el("span", {}, A.el("b", {}, fmt(w.generation)), " MW generating"),
          A.el("span", {}, "*excl. rooftop solar · ", new Date(w.interval).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: "Australia/Perth" }), " AWST"))));
    }
  }

  function renderFlows() {
    const list = $("flows");
    list.replaceChildren();
    for (const f of [...(S.nem.interconnectors || [])].sort((a, b) => b.mw - a.mw)) {
      const pct = f.limit ? Math.min(100, (f.mw / f.limit) * 100) : 0;
      list.append(A.el("li", {},
        A.el("span", {}, f.name, " ", A.el("span", { class: "fdir" }, `${RSHORT[f.from]} → ${RSHORT[f.to]}`)),
        A.el("span", { class: "fmw" }, `${fmt(f.mw)} / ${fmt(f.limit)} MW`),
        A.el("span", { class: "fbar" }, A.el("span", { class: pct > 90 ? "tight" : "", style: `width:${pct}%` }))));
    }
  }

  function renderEmitters() {
    const list = $("emitters");
    list.replaceChildren();
    const top = S.stations.filter((s) => s.co2 > 0).sort((a, b) => b.co2 - a.co2).slice(0, 8);
    for (const s of top) {
      list.append(A.el("li", {}, A.el("button", { type: "button", onclick: () => {
        if (s.lat == null) return;
        A.map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(A.map.getZoom(), 7), essential: true });
        A.map.once("moveend", () => stationPopup(s, [s.lon, s.lat]));
      } },
        A.el("span", { class: "where" }, s.name, A.el("small", {}, `${FUELS[s.fuel]?.label || s.fuel} · ${RSHORT[s.region]} · ${fmt(s.mw)} MW`)),
        A.el("span", { class: "score", style: `background:${FUELS[s.fuel]?.color || "#999"}` }, fmt(s.co2)))));
    }
  }

  // ---------- charts ----------
  const SERIES = [
    { i: 1, label: "Emissions intensity", unit: "kg/MWh", color: "#c9b8a6", dp: 0 },
    { i: 2, label: "Renewables", unit: "%", color: "#3fae8c", dp: 1 },
    { i: 0, label: "Spot price", unit: "$/MWh", color: "#e3a857", dp: 0 },
    { i: 3, label: "CO₂", unit: "t/h", color: "#a4693f", dp: 0 },
  ];

  function renderCharts() {
    const box = $("nemCharts");
    box.replaceChildren();
    const key = S.chartRegion;
    const hist = key === "WEM" ? (S.nem.wa?.history || []).map((h) => ({ t: h.t, WEM: h.v })) : (S.nem.history || []).filter((h) => h[key]);
    const name = key === "nem" ? "Whole NEM" : RNAME[key];
    $("histHint").textContent = hist.length < 288 ? `${name} · ${Math.round(hist.length / 12 * 10) / 10} h recorded so far` : name;
    document.querySelectorAll(".region").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === key)));
    if (hist.length < 2) {
      box.append(A.el("p", { class: "fine" }, "History builds up from the first update, one point every 5 minutes. Check back shortly."));
      return;
    }
    const t0 = Date.parse(hist[0].t), t1 = Date.parse(hist[hist.length - 1].t);
    for (const s of SERIES) {
      const pts = hist.map((h) => [Date.parse(h.t), h[key][s.i]]).filter((p) => p[1] != null);
      if (pts.length < 2) continue;
      const vals = pts.map((p) => p[1]);
      let lo = Math.min(...vals), hi = Math.max(...vals);
      if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
      const W = 300, H = 56, pad = 3;
      const x = (t) => ((t - t0) / (t1 - t0 || 1)) * W;
      const y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (H - pad * 2);
      const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
      const area = `${line}L${x(pts[pts.length - 1][0]).toFixed(1)},${H}L${x(pts[0][0]).toFixed(1)},${H}Z`;
      const last = pts[pts.length - 1];
      const zero = lo < 0 && hi > 0 ? `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="currentColor" stroke-opacity=".25" stroke-dasharray="3 3"/>` : "";
      const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${s.label} over the last ${Math.round((t1 - t0) / 36e5)} hours">
        <path d="${area}" fill="${s.color}" fill-opacity=".14"/>${zero}
        <path d="${line}" fill="none" stroke="${s.color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
        <circle cx="${x(last[0])}" cy="${y(last[1])}" r="2.6" fill="${s.color}"/></svg>`;
      const cur = s.i === 0 ? money(last[1]) : `${fmt(last[1], s.dp)} ${s.unit}`;
      const range = s.i === 0 ? `${money(lo)} – ${money(hi)}` : `${fmt(lo, s.dp)} – ${fmt(hi, s.dp)}`;
      const wrap = A.el("div", { class: "chart" }, A.el("div", { class: "chart-head" }, A.el("span", {}, s.label, " · ", range), A.el("b", {}, cur)));
      wrap.insertAdjacentHTML("beforeend", svg);
      box.append(wrap);
    }
  }

  function renderUpdated() {
    const n = S.nem;
    if (!n) return;
    const age = (Date.now() - Date.parse(n.interval)) / 60000;
    const when = new Date(n.interval).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: "Australia/Brisbane" });
    $("nemUpdated").replaceChildren(A.el("span", { class: "dot" + (age > 30 ? " stale" : "") }),
      `Dispatch interval ${when} AEST · ${A.ago(n.interval)}`);
  }


  // ---------- price forecast ----------
  function forecastSeries(key) {
    const n = S.nem;
    if (key === "WEM") return (n.wa?.forecast || []).map((f) => [Date.parse(f.t), f.price]).filter((p) => p[1] != null);
    const fc = n.forecast;
    if (!fc) return [];
    const val = (pt) => {
      if (key !== "nem") return pt[key]?.[0];
      let sum = 0, dem = 0; // demand-weighted across the NEM
      for (const r of ["QLD1", "NSW1", "VIC1", "SA1", "TAS1"]) if (pt[r]?.[1]) { sum += pt[r][0] * pt[r][1]; dem += pt[r][1]; }
      return dem ? sum / dem : null;
    };
    const p5 = (fc.p5?.points || []).map((pt) => [Date.parse(pt.t), val(pt)]);
    const lastP5 = p5.length ? p5[p5.length - 1][0] : 0;
    const pd = (fc.predispatch?.points || []).map((pt) => [Date.parse(pt.t), val(pt)]).filter((p) => p[0] > lastP5);
    return [...p5, ...pd].filter((p) => p[1] != null);
  }

  function renderForecast() {
    const box = $("nemForecast");
    box.replaceChildren();
    const key = S.chartRegion;
    const pts = forecastSeries(key);
    $("fcHint").textContent = key === "nem" ? "Whole NEM, $/MWh" : `${RNAME[key]}, $/MWh`;
    if (pts.length < 2) { box.append(A.el("p", { class: "fine" }, "No forecast available right now.")); return; }
    const tz = key === "WEM" ? "Australia/Perth" : "Australia/Brisbane";
    const W = 300, H = 70, pad = 4;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
    const vals = pts.map((p) => p[1]);
    let lo = Math.min(...vals, 0), hi = Math.max(...vals);
    if (hi - lo < 1) hi = lo + 1;
    const x = (t) => ((t - t0) / (t1 - t0 || 1)) * W, y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (H - pad * 2);
    const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
    const area = `${line}L${W},${H}L0,${H}Z`;
    const zero = lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="currentColor" stroke-opacity=".3" stroke-dasharray="3 3"/>` : "";
    const time = (t) => new Date(t).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: tz });
    const min = pts.reduce((a, b) => (b[1] < a[1] ? b : a)), max = pts.reduce((a, b) => (b[1] > a[1] ? b : a));
    const wrap = A.el("div", { class: "chart" },
      A.el("div", { class: "chart-head" }, A.el("span", {}, `Now → ${time(t1)}${key === "WEM" ? " AWST" : " AEST"}`),
        A.el("b", {}, `low ${money(min[1])} at ${time(min[0])} · high ${money(max[1])} at ${time(max[0])}`)));
    wrap.insertAdjacentHTML("beforeend", `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Forecast spot price">
      <path d="${area}" fill="#e3a857" fill-opacity=".12"/>${zero}
      <path d="${line}" fill="none" stroke="#e3a857" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
      <circle cx="${x(min[0])}" cy="${y(min[1])}" r="2.6" fill="#5fd4e6"/><circle cx="${x(max[0])}" cy="${y(max[1])}" r="2.6" fill="#e04a3f"/></svg>`);
    box.append(wrap);
    const cheap = pts.filter((p) => p[1] <= 0);
    if (cheap.length && key !== "WEM") box.append(A.el("p", { class: "fine" }, `Prices forecast at or below zero from ${time(cheap[0][0])}: a sign of surplus solar or wind.`));
  }

  // ---------- FCAS ----------
  const FCAS_ROWS = [["Regulation", "reg"], ["1 second", "1s"], ["6 seconds", "6s"], ["60 seconds", "60s"], ["5 minutes", "5m"]];
  function renderFcas() {
    const box = $("fcas");
    box.replaceChildren();
    const key = S.chartRegion === "nem" || S.chartRegion === "WEM" ? "NSW1" : S.chartRegion;
    const f = S.nem.regions[key]?.fcas;
    $("fcasHint").textContent = `${RNAME[key]}${S.chartRegion === "WEM" ? " (WA not shown)" : ""}`;
    if (!f) return;
    const t = A.el("table", { class: "fcas-table" }, A.el("thead", {}, A.el("tr", {}, A.el("th", {}, "Response"), A.el("th", {}, "Raise"), A.el("th", {}, "Lower"))));
    const tb = A.el("tbody");
    for (const [label, k] of FCAS_ROWS) tb.append(A.el("tr", {}, A.el("td", {}, label), A.el("td", {}, money(f["raise_" + k])), A.el("td", {}, money(f["lower_" + k]))));
    t.append(tb);
    box.append(t);
  }

  // ---------- transport (estimates) ----------
  // Share of a day's road traffic in each hour (typical Australian counts), weekday and weekend
  const WEEKDAY = [0.8, 0.5, 0.4, 0.4, 0.7, 1.8, 4.5, 7.2, 7.5, 5.6, 5.0, 5.1, 5.3, 5.3, 5.6, 6.6, 7.6, 7.6, 5.9, 4.2, 3.3, 2.9, 2.3, 1.5];
  const WEEKEND = [1.4, 1.0, 0.7, 0.5, 0.5, 0.8, 1.6, 2.8, 4.4, 5.8, 6.6, 6.9, 7.0, 6.9, 6.7, 6.5, 6.3, 6.0, 5.2, 4.2, 3.5, 3.0, 2.5, 1.9];
  const ROAD_T_PER_YEAR = 86e6;
  function roadNow(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(date);
    const hour = +parts.find((p) => p.type === "hour").value % 24, wd = parts.find((p) => p.type === "weekday").value;
    const weekend = wd.startsWith("Sat") || wd.startsWith("Sun");
    const avgDay = ROAD_T_PER_YEAR / 365, weekdayDay = (avgDay * 7) / (5 + 2 * 0.85);
    const prof = weekend ? WEEKEND : WEEKDAY, sum = prof.reduce((a, b) => a + b, 0);
    // Freight and long-distance travel run around the clock, so fuel use is flatter than car counts: blend 60/40
    const share = 0.6 * (prof[hour] / sum) + 0.4 / 24;
    return { tph: (weekend ? weekdayDay * 0.85 : weekdayDay) * share, avg: ROAD_T_PER_YEAR / 8760, weekend };
  }

  function renderTransport() {
    const road = roadNow();
    $("roadCo2").textContent = fmt(road.tph);
    $("roadSub").textContent = `${road.tph > road.avg * 1.15 ? "busy" : road.tph < road.avg * 0.6 ? "quiet" : "typical"} ${road.weekend ? "weekend" : "weekday"} hour · average ${fmt(road.avg)}`;
    const av = S.nem.aviation;
    if (av) {
      $("airCo2").textContent = fmt(av.co2_t_per_h);
      const b = av.by_class || {};
      const when = A.ago(new Date(av.time * 1000).toISOString());
      $("airSub").textContent = `${fmt(av.count)} airborne: ${fmt(b.jet || 0)} jets, ${fmt(b.regional || 0)} regional, ${fmt(b.light || 0)} light · ${when}`;
      $("planeTime").textContent = when;
    } else {
      $("airSub").textContent = "aircraft feed unavailable";
    }
    // Side by side, t CO2 per hour right now
    const rows = [["Grid: east coast (NEM)", S.nem.nem.co2_t_per_h, "#a4693f"], ["Grid: WA", S.nem.wa?.co2_t_per_h, "#7d766e"],
      ["Road (modelled)", road.tph, "#e8885a"], ["Aviation", av?.co2_t_per_h, "#b9c7ff"]].filter((r) => r[1] != null);
    const max = Math.max(...rows.map((r) => r[1]));
    $("compare").replaceChildren(A.el("p", { class: "compare-title" }, "CO₂ per hour, right now"),
      ...rows.map(([label, v, c]) => A.el("div", { class: "cmp" }, A.el("span", {}, label), A.el("b", {}, fmt(v)),
        A.el("span", { class: "fbar" }, A.el("span", { style: `width:${(v / max) * 100}%;background:${c}` })))));
  }

  async function loadPlanes() {
    try {
      const j = await getJSON("aircraft");
      S.planes = j;
      const feats = (j.planes || []).map(([lon, lat, alt, vel, cls], i) =>
        ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { i, cls } }));
      A.map.getSource("aircraft")?.setData({ type: "FeatureCollection", features: feats });
    } catch (e) {
      A.toast("Aircraft positions are unavailable right now.");
    }
  }

  function planePopup(f) {
    const pl = S.planes?.planes?.[f.properties.i];
    if (!pl) return;
    const [, , alt, vel, cls, call, country] = pl;
    const burn = { jet: 2.8, regional: 0.8, light: 0.05 }[cls];
    const node = A.el("div", { class: "pop" },
      A.el("h3", {}, call || "Unidentified aircraft"),
      A.el("p", { class: "meta" }, `${{ jet: "Jet", regional: "Turboprop / regional jet", light: "Light aircraft or helicopter" }[cls]} (guessed from speed) · ${country}`),
      A.el("table", {}, A.el("tbody", {},
        A.el("tr", {}, A.el("td", {}, "Altitude"), A.el("td", {}, `${fmt(alt * 3.281)} ft`), A.el("td")),
        A.el("tr", {}, A.el("td", {}, "Speed"), A.el("td", {}, `${fmt(vel * 1.944)} knots`), A.el("td")),
        A.el("tr", {}, A.el("td", {}, "CO₂, rough"), A.el("td", {}, `≈ ${fmt(burn * 3.16, 1)} t/h`), A.el("td")))),
      A.el("p", { class: "note" }, `Position from OpenSky ${S.planes.time ? A.ago(new Date(S.planes.time * 1000).toISOString()) : ""}. Fuel burn is typical for the class, not this aircraft.`));
    new maplibregl.Popup({ maxWidth: "300px", offset: 8 }).setLngLat(f.geometry.coordinates).setDOMContent(node).addTo(A.map);
  }

  // ---------- popup ----------
  function stationPopup(s, lngLat) {
    if (!s) return;
    const pct = s.capacity ? Math.min(100, Math.max(0, (s.mw / s.capacity) * 100)) : null;
    const node = A.el("div", { class: "pop" },
      A.el("h3", {}, s.name),
      A.el("p", { class: "meta" }, `${FUELS[s.fuel]?.label || s.fuel} · ${RNAME[s.region]}`),
      A.el("div", { class: "big" }, A.el("strong", {}, fmt(s.mw)), A.el("span", { class: "meta" }, s.capacity ? `MW of ${fmt(s.capacity)} MW (${Math.round(pct)}%)` : "MW right now")),
      A.el("table", {}, A.el("tbody", {},
        A.el("tr", {}, A.el("td", {}, "CO₂ now"), A.el("td", {}, `${fmt(s.co2)} t/h`), A.el("td")),
        s.mw > 1 && s.co2 > 0 ? A.el("tr", {}, A.el("td", {}, "Intensity"), A.el("td", {}, `${fmt((s.co2 / s.mw) * 1000)} kg/MWh`), A.el("td")) : null,
        s.co2 > 0 ? A.el("tr", {}, A.el("td", {}, "Per day at this rate"), A.el("td", {}, `${fmt(s.co2 * 24)} t`), A.el("td")) : null)),
      A.el("p", { class: "note" }, s.region === "WEM"
        ? "Live 5-minute dispatch from AEMO WA, times a typical emission factor for its fuel."
        : "Live 5-minute output from AEMO, times AEMO's emission factor for each unit."));
    new maplibregl.Popup({ maxWidth: "300px", offset: 10 }).setLngLat(lngLat).setDOMContent(node).addTo(A.map);
  }

  // ---------- wiring ----------
  function init() {
    A = window.AAW;
    addLayers();
    refresh();
    setInterval(refresh, 120000);
    $("gridShowFossilOnly").addEventListener("change", (e) => { S.fossilOnly = e.target.checked; renderMap(); });
    document.addEventListener("aaw:layer", (e) => {
      if (e.detail.name === "flows") showMarkers(e.detail.on);
      if (e.detail.name === "aircraft") { S.planesOn = e.detail.on; if (e.detail.on) loadPlanes(); }
    });
    setInterval(() => { if (S.nem) renderTransport(); }, 300000);
    // Power stations in the search box
    A.searchers.push((q) => S.stations.filter((s) => s.lat != null && s.name.toLowerCase().includes(q)).slice(0, 5).map((s) => ({
      label: s.name, kind: `${FUELS[s.fuel]?.label || s.fuel} · ${RSHORT[s.region]}`,
      open: () => {
        if (A.state.tab !== "grid") document.getElementById("tabBtn-grid").click();
        A.map.flyTo({ center: [s.lon, s.lat], zoom: Math.max(A.map.getZoom(), 9), speed: 2, essential: true });
        A.map.once("moveend", () => stationPopup(s, [s.lon, s.lat]));
      } })));
    document.addEventListener("aaw:tab", (e) => { if (e.detail === "grid") renderUpdated(); });
    setInterval(renderUpdated, 60000);
  }
  if (window.AAW?.ready) init();
  else document.addEventListener("aaw:ready", init, { once: true });
})();
