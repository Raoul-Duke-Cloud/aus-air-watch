/* Aus Air Watch — map + panel. Data comes from ./data/*.json, rebuilt hourly. */
(() => {
  "use strict";

  // ---------- Air Quality Index ----------
  // AQI = reading / national (NEPM) standard × 100. The worst pollutant sets the overall score.
  const POLLUTANTS = {
    overall: { label: "Overall" },
    pm25: { label: "PM2.5", long: "Fine particles (PM2.5)", unit: "µg/m³", std: 25 },
    pm10: { label: "PM10", long: "Coarse particles (PM10)", unit: "µg/m³", std: 50 },
    o3:   { label: "Ozone", long: "Ozone (O₃)", unit: "pphm", std: 10 },
    no2:  { label: "NO₂", long: "Nitrogen dioxide (NO₂)", unit: "pphm", std: 8 },
    so2:  { label: "SO₂", long: "Sulfur dioxide (SO₂)", unit: "pphm", std: 10, hidden: true },
    co:   { label: "CO", long: "Carbon monoxide (CO)", unit: "ppm", std: 9, hidden: true },
  };
  const SCORED = ["pm25", "pm10", "o3", "no2", "so2", "co"];
  const BANDS = [
    { max: 33, name: "Very good", color: "#2fa58f" },
    { max: 66, name: "Good", color: "#7cc24f" },
    { max: 99, name: "Fair", color: "#f0c94a" },
    { max: 149, name: "Poor", color: "#f2954a" },
    { max: 199, name: "Very poor", color: "#e04a3f" },
    { max: Infinity, name: "Hazardous", color: "#9a46b3" },
  ];
  const NSW_CATS = ["Good", "Fair", "Poor", "Very poor", "Extremely poor"];
  const band = (aqi) => BANDS.find((b) => aqi <= b.max);

  function aqiOf(point, key) {
    const v = point.values || {};
    if (key !== "overall") {
      const p = POLLUTANTS[key];
      return v[key] == null ? null : Math.round((v[key] / p.std) * 100);
    }
    let best = null, by = null;
    for (const k of SCORED) {
      if (v[k] == null) continue;
      const s = Math.round((v[k] / POLLUTANTS[k].std) * 100);
      if (best == null || s > best) { best = s; by = k; }
    }
    point._driver = by;
    return best;
  }

  // ---------- state ----------
  const state = { pollutant: "overall", showModel: true, air: [], plumes: [], hotspots: [], incidents: [], meta: null };
  const HOME = { center: [134, -27], zoom: innerWidth < 760 ? 2.3 : 3.1 };
  const $ = (id) => document.getElementById(id);

  // ---------- map ----------
  const GIBS = (layer, tms, date) =>
    `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${date || "default"}/${tms}/{z}/{y}/{x}.png`;
  const SAT = {
    "sat-smoke": { layer: "MODIS_Combined_MAIAC_L2G_AerosolOpticalDepth", tms: "GoogleMapsCompatible_Level7", max: 7, key: "smoke", opacity: 0.75 },
    "sat-no2": { layer: "TROPOMI_L2_Nitrogen_Dioxide_Tropospheric_Column", tms: "GoogleMapsCompatible_Level6", max: 6, key: "no2", opacity: 0.75 },
    // Monthly average: a single day of AIRS only covers orbit strips, which shows as bands
    "sat-methane": { layer: "AIRS_L3_Methane_400hPa_Volume_Mixing_Ratio_Monthly_Day", tms: "GoogleMapsCompatible_Level6", max: 6, key: "methane", opacity: 0.6 },
  };
  const FIRES_WMS = "https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1" +
    "&LAYERS=VIIRS_NOAA20_Thermal_Anomalies_375m_All&STYLES=&FORMAT=image%2Fpng&TRANSPARENT=true&SRS=EPSG%3A3857" +
    "&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}";

  const style = {
    version: 8,
    projection: { type: "globe" },
    sky: { "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0] },
    // Basemap: NASA Black Marble (Earth at night) with NASA coastlines, borders and place names. No API keys.
    sources: {
      base: {
        type: "raster", tileSize: 256, maxzoom: 8,
        tiles: [GIBS("VIIRS_Black_Marble", "GoogleMapsCompatible_Level8")],
        attribution: 'Imagery <a href="https://earthdata.nasa.gov/gibs">NASA GIBS</a> · Black Marble',
      },
      features: {
        type: "raster", tileSize: 256, maxzoom: 13,
        tiles: ["https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Reference_Features_15m/default/GoogleMapsCompatible_Level13/{z}/{y}/{x}.png"],
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      },
      labels: {
        type: "raster", tileSize: 256, maxzoom: 13,
        tiles: ["https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/Reference_Labels_15m/default/GoogleMapsCompatible_Level13/{z}/{y}/{x}.png"],
      },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#0b1214" } },
      { id: "base", type: "raster", source: "base", paint: { "raster-brightness-max": 0.8, "raster-saturation": -0.3 } },
      { id: "features", type: "raster", source: "features", paint: { "raster-opacity": 0.35 } },
      { id: "labels", type: "raster", source: "labels", minzoom: 4, paint: { "raster-opacity": 0.8 } },
    ],
  };

  // Arrive from the Pacific: start zoomed out to the east, then settle over Australia.
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const map = new maplibregl.Map({
    container: "map", style, center: reduced ? HOME.center : [170, -20], zoom: reduced ? HOME.zoom : 1.6, minZoom: 1.2, maxZoom: 13,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), "bottom-right");

  const empty = { type: "FeatureCollection", features: [] };

  function addLayers() {
    const dates = (state.meta && state.meta.gibs_dates) || {};

    // Satellite rasters sit under the labels
    for (const [id, s] of Object.entries(SAT)) {
      map.addSource(id, { type: "raster", tileSize: 256, maxzoom: s.max, tiles: [GIBS(s.layer, s.tms, dates[s.key])],
        attribution: '<a href="https://earthdata.nasa.gov/gibs">NASA GIBS</a>' });
      map.addLayer({ id, type: "raster", source: id, layout: { visibility: "none" }, paint: { "raster-opacity": s.opacity } }, "labels");
    }
    map.addSource("sat-fires", { type: "raster", tileSize: 256, tiles: [FIRES_WMS], maxzoom: 9 });
    map.addLayer({ id: "sat-fires", type: "raster", source: "sat-fires", layout: { visibility: "none" } }, "labels");

    // Methane plumes
    map.addSource("methane", { type: "geojson", data: empty });
    const plumeR = ["interpolate", ["linear"], ["sqrt", ["coalesce", ["get", "emission"], 200]], 10, 3, 30, 6, 70, 12, 110, 18];
    map.addLayer({ id: "methane-glow", type: "circle", source: "methane",
      paint: { "circle-radius": ["*", plumeR, 2.2], "circle-color": "#5fd4e6", "circle-opacity": 0.12, "circle-blur": 1 } });
    map.addLayer({ id: "methane", type: "circle", source: "methane",
      paint: { "circle-radius": plumeR, "circle-color": "#5fd4e6", "circle-opacity": 0.55,
        "circle-stroke-color": "#bff4fb", "circle-stroke-width": 1, "circle-stroke-opacity": 0.8 } });

    // Fire hotspots (older = dimmer)
    map.addSource("hotspots", { type: "geojson", data: empty });
    map.addLayer({ id: "hotspots", type: "circle", source: "hotspots",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.6, 8, 4, 12, 7],
        "circle-color": ["interpolate", ["linear"], ["get", "age"], 0, "#ffd166", 24, "#ff6b2c", 72, "#b3261e"],
        "circle-opacity": ["interpolate", ["linear"], ["get", "age"], 0, 0.95, 72, 0.45],
      } });

    // Air quality: stations solid, model estimates as rings
    map.addSource("air", { type: "geojson", data: empty });
    const aqColor = ["step", ["get", "aqi"], BANDS[0].color, 34, BANDS[1].color, 67, BANDS[2].color, 100, BANDS[3].color, 150, BANDS[4].color, 200, BANDS[5].color];
    map.addLayer({ id: "air-model", type: "circle", source: "air", filter: ["==", ["get", "source"], "model"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 7, 8, 13],
        "circle-color": aqColor, "circle-opacity": 0.22,
        "circle-stroke-color": aqColor, "circle-stroke-width": 2,
      } });
    map.addLayer({ id: "air-station", type: "circle", source: "air", filter: ["==", ["get", "source"], "station"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4.5, 8, 9],
        "circle-color": aqColor,
        "circle-stroke-color": "#0b1214", "circle-stroke-width": 1.5,
      } });

    // NSW RFS incidents
    map.addSource("incidents", { type: "geojson", data: empty });
    map.addLayer({ id: "incidents", type: "circle", source: "incidents",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4, 9, 8],
        "circle-color": ["match", ["get", "alert"], "Emergency Warning", "#e04a3f", "Watch and Act", "#f2954a", "Advice", "#f0c94a", "#8ea29b"],
        "circle-stroke-color": "#e4ece8", "circle-stroke-width": 2,
      } });

    for (const id of ["air-station", "air-model", "methane", "hotspots", "incidents"]) {
      map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", id, () => (map.getCanvas().style.cursor = ""));
    }
    map.on("click", (e) => {
      const order = ["incidents", "air-station", "air-model", "methane", "hotspots"].filter((l) => map.getLayer(l) && map.getLayoutProperty(l, "visibility") !== "none");
      const f = map.queryRenderedFeatures(e.point, { layers: order });
      if (!f.length) return;
      const top = order.map((l) => f.find((x) => x.layer.id === l)).find(Boolean);
      showPopup(top, e.lngLat);
    });
  }

  // ---------- render data ----------
  const fc = (features) => ({ type: "FeatureCollection", features });
  const pt = (lon, lat, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: props });

  function visibleAir() {
    return state.air.filter((p) => state.showModel || p.source === "station");
  }

  function renderAir() {
    const feats = [];
    for (const p of visibleAir()) {
      const aqi = aqiOf(p, state.pollutant);
      if (aqi == null) continue;
      p._aqi = aqi;
      feats.push(pt(p.lon, p.lat, { id: p.id, source: p.source, aqi }));
    }
    if (map.getSource("air")) map.getSource("air").setData(fc(feats));
    renderRank();
    renderWorst();
  }

  function renderStatic() {
    const now = Date.now();
    map.getSource("methane").setData(fc(state.plumes.map((p, i) => pt(p.lon, p.lat, { i, emission: p.emission }))));
    map.getSource("hotspots").setData(fc(state.hotspots.map((h, i) =>
      pt(h.lon, h.lat, { i, age: h.time ? Math.max(0, (now - Date.parse(h.time)) / 36e5) : 48 }))));
    map.getSource("incidents").setData(fc(state.incidents.map((x, i) => pt(x.lon, x.lat, { i, alert: x.alert || "" }))));
  }

  // ---------- panel ----------
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v;
      else if (k === "style") n.style.cssText = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) n.append(k.nodeType ? k : String(k));
    return n;
  }

  function buildControls() {
    const seg = $("pollutants");
    for (const [key, p] of Object.entries(POLLUTANTS)) {
      if (p.hidden) continue;
      seg.append(el("button", { type: "button", role: "radio", "aria-checked": String(key === state.pollutant), "data-key": key,
        onclick: () => {
          state.pollutant = key;
          seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.key === key)));
          $("rankHint").textContent = key === "overall" ? "by overall AQI" : `by ${p.label} AQI`;
          renderAir();
        } }, p.label));
    }
    const scale = $("scale");
    let lo = 0;
    for (const b of BANDS) {
      scale.append(el("li", { style: `--c:${b.color}` }, el("b", {}, b.max === Infinity ? `${lo}+` : `${lo}–${b.max}`), b.name));
      lo = b.max + 1;
    }
    $("showModel").addEventListener("change", (e) => { state.showModel = e.target.checked; renderAir(); });

    document.querySelectorAll("[data-layer]").forEach((cb) => cb.addEventListener("change", () => setLayer(cb.dataset.layer, cb.checked)));

    $("projBtn").addEventListener("click", () => {
      const globe = map.getProjection()?.type === "globe";
      map.setProjection({ type: globe ? "mercator" : "globe" });
      $("projBtn").textContent = globe ? "Globe" : "Flat map";
      $("projBtn").setAttribute("aria-pressed", String(!globe));
    });
    $("homeBtn").addEventListener("click", () => map.flyTo({ ...HOME, pitch: 0, bearing: 0 }));
    $("sheetToggle").addEventListener("click", () => {
      const c = $("panel").classList.toggle("collapsed");
      $("sheetToggle").textContent = c ? "Show" : "Hide";
      $("sheetToggle").setAttribute("aria-expanded", String(!c));
      setTimeout(() => map.resize(), 50);
    });
  }

  function setLayer(name, on) {
    const ids = { air: ["air-station", "air-model"], methane: ["methane", "methane-glow"] }[name] || [name];
    for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }

  function scorePill(aqi) {
    const b = band(aqi);
    return el("span", { class: "score", style: `background:${b.color}`, title: b.name }, aqi);
  }

  function renderRank() {
    const list = $("rank");
    list.replaceChildren();
    const ranked = visibleAir().filter((p) => p._aqi != null && aqiOf(p, state.pollutant) != null)
      .sort((a, b) => b._aqi - a._aqi).slice(0, 8);
    if (!ranked.length) { list.append(el("li", { class: "empty" }, "No readings for this pollutant yet.")); return; }
    for (const p of ranked) {
      list.append(el("li", {}, el("button", { type: "button", onclick: () => focusPoint(p) },
        el("span", { class: "where" }, p.name, el("small", {}, p.source === "station" ? p.region : `${p.state} · model`)),
        scorePill(p._aqi))));
    }
  }

  function renderWorst() {
    const all = visibleAir().map((p) => ({ p, s: aqiOf(p, "overall") })).filter((x) => x.s != null).sort((a, b) => b.s - a.s);
    if (!all.length) return;
    const { p, s } = all[0];
    const b = band(s);
    $("worstName").textContent = p.name;
    $("worstSub").replaceChildren(el("span", { class: "pill", style: `background:${b.color}` }, `AQI ${s} · ${b.name}`),
      `${p._driver ? POLLUTANTS[p._driver].label + " · " : ""}${p.source === "station" ? p.region + " station" : p.state + " model estimate"}`);
  }

  function renderStats() {
    const n = state.hotspots.length;
    $("fireCount").textContent = n.toLocaleString("en-AU");
    const byState = {};
    for (const h of state.hotspots) if (h.state) byState[h.state] = (byState[h.state] || 0) + 1;
    const top = Object.entries(byState).sort((a, b) => b[1] - a[1])[0];
    const live = state.incidents.filter((x) => x.alert && x.alert !== "Not Applicable").length;
    $("fireSub").textContent = `${top ? `most in ${top[0]} · ` : ""}${state.incidents.length} NSW incidents${live ? `, ${live} with alerts` : ""}`;

    $("ch4Count").textContent = state.plumes.length.toLocaleString("en-AU");
    const biggest = state.plumes.filter((p) => p.emission).sort((a, b) => b.emission - a.emission)[0];
    const coal = state.plumes.filter((p) => p.sector === "Coal mining").length;
    $("ch4Sub").textContent = biggest
      ? `largest ${biggest.emission.toLocaleString("en-AU")} kg/h · ${Math.round((coal / Math.max(1, state.plumes.length)) * 100)}% from coal mines`
      : "";
  }

  function ago(iso) {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  }

  function renderUpdated() {
    const m = state.meta;
    const u = $("updated");
    if (!m) { u.textContent = "Couldn't load the data files. Try reloading the page."; return; }
    const stale = Date.now() - Date.parse(m.generated) > 3 * 36e5;
    const down = Object.entries(m.sources || {}).filter(([, s]) => !s.ok).map(([k]) => ({ nsw: "NSW EPA", model: "model", methane: "methane", hotspots: "hotspots", incidents: "RFS" }[k] || k));
    u.replaceChildren(el("span", { class: "dot" + (stale ? " stale" : "") }), `Updated ${ago(m.generated)}`,
      m.sources?.nsw?.ok ? ` · NSW readings to ${m.sources.nsw.as_of.replace(/^\d{4}-(\d\d)-(\d\d) (\d\d:\d\d).*/, "$3, $2/$1")}` : "",
      down.length ? ` · offline: ${down.join(", ")}` : "");
    const d = m.gibs_dates || {};
    document.querySelectorAll("[data-date]").forEach((s) => {
      const v = d[s.dataset.date];
      const opts = s.dataset.date === "methane" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" };
      s.textContent = v ? new Date(v + "T00:00:00").toLocaleDateString("en-AU", opts) : "";
    });
  }

  // ---------- popups ----------
  let popup;
  function showPopup(f, lngLat) {
    const id = f.layer.id;
    let node;
    if (id.startsWith("air")) node = airPopup(state.air.find((p) => p.id === f.properties.id));
    else if (id === "methane") node = plumePopup(state.plumes[f.properties.i]);
    else if (id === "hotspots") node = hotspotPopup(state.hotspots[f.properties.i]);
    else if (id === "incidents") node = incidentPopup(state.incidents[f.properties.i]);
    if (!node) return;
    popup?.remove();
    popup = new maplibregl.Popup({ maxWidth: "300px", offset: 10 }).setLngLat(f.geometry.coordinates || lngLat).setDOMContent(node).addTo(map);
  }

  function airPopup(p) {
    if (!p) return null;
    const s = aqiOf(p, "overall");
    const b = band(s);
    const rows = SCORED.filter((k) => p.values[k] != null).map((k) => {
      const P = POLLUTANTS[k];
      const a = Math.round((p.values[k] / P.std) * 100);
      return el("tr", {}, el("td", {}, P.label), el("td", {}, `${p.values[k]} ${P.unit}`),
        el("td", {}, el("span", { class: "bar", style: `width:${Math.max(4, Math.min(48, a / 4))}px;background:${band(a).color}` }), " ", a));
    });
    const when = p.source === "station"
      ? `NSW EPA station · ${p.region} · ${p.time_label || ""}`
      : `Model estimate (CAMS) · ${p.state} · ${p.time_utc ? new Date(p.time_utc + "Z").toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : ""}`;
    return el("div", { class: "pop" },
      el("h3", {}, p.name), el("p", { class: "meta" }, when),
      el("div", { class: "big" }, el("strong", {}, s), el("span", { class: "pill", style: `background:${b.color}` }, b.name),
        el("span", { class: "meta" }, p._driver ? `driven by ${POLLUTANTS[p._driver].label}` : "")),
      el("table", {}, el("tbody", {}, ...rows)),
      p.source === "station" && p.category != null ? el("p", { class: "note" }, `NSW official category: ${NSW_CATS[p.category]}`) : null,
      p.values.ch4 != null ? el("p", { class: "note" }, `Methane (model): ${p.values.ch4.toLocaleString("en-AU")} µg/m³`) : null);
  }

  function plumePopup(p) {
    if (!p) return null;
    const date = p.time ? new Date(p.time).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
    return el("div", { class: "pop" },
      el("h3", {}, "Methane plume"), el("p", { class: "meta" }, `${p.sector} · seen ${date}`),
      el("div", { class: "big" }, el("strong", {}, p.emission != null ? p.emission.toLocaleString("en-AU") : "–"), el("span", { class: "meta" }, "kg of methane per hour")),
      el("table", {}, el("tbody", {},
        p.uncertainty != null ? el("tr", {}, el("td", {}, "Uncertainty"), el("td", {}, `± ${p.uncertainty.toLocaleString("en-AU")} kg/h`), el("td")) : null,
        p.emission != null ? el("tr", {}, el("td", {}, "CO₂ equivalent*"), el("td", {}, `${Math.round(p.emission * 82.5 / 1000).toLocaleString("en-AU")} t/h`), el("td")) : null,
        el("tr", {}, el("td", {}, "Detected by"), el("td", {}, p.platform || "–"), el("td")),
        p.wind != null ? el("tr", {}, el("td", {}, "Wind"), el("td", {}, `${p.wind} m/s`), el("td")) : null)),
      el("p", { class: "note" }, "A snapshot at the moment of the overpass, not a continuous rate. *20-year warming potential (GWP20 = 82.5). Data: Carbon Mapper."));
  }

  function hotspotPopup(h) {
    if (!h) return null;
    return el("div", { class: "pop" },
      el("h3", {}, "Fire hotspot"), el("p", { class: "meta" }, `${h.satellite || "Satellite"} · ${h.time ? ago(h.time) : ""}`),
      el("table", {}, el("tbody", {},
        h.power != null ? el("tr", {}, el("td", {}, "Fire power"), el("td", {}, `${h.power} MW`), el("td")) : null,
        h.confidence != null ? el("tr", {}, el("td", {}, "Confidence"), el("td", {}, `${h.confidence}%`), el("td")) : null,
        h.state ? el("tr", {}, el("td", {}, "State"), el("td", {}, h.state), el("td")) : null)),
      el("p", { class: "note" }, "A heat signature seen from orbit. It may be a bushfire, a planned burn or industrial heat. Data: Digital Earth Australia."));
  }

  function incidentPopup(x) {
    if (!x) return null;
    return el("div", { class: "pop" },
      el("h3", {}, x.title || "Incident"), el("p", { class: "meta" }, `NSW RFS · ${x.alert || ""}`),
      el("table", {}, el("tbody", {},
        ...[["Type", x.type], ["Status", x.status], ["Size", x.size], ["Location", x.location], ["Agency", x.agency], ["Updated", x.updated]]
          .filter(([, v]) => v).map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", { style: "text-align:right;font-family:var(--body)" }, v), el("td"))))),
      el("p", { class: "note" }, "For warnings and safety advice, check Fires Near Me or your state fire service."));
  }

  function focusPoint(p) {
    map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 7), essential: true });
    map.once("moveend", () => {
      const f = { layer: { id: "air" }, properties: { id: p.id }, geometry: { coordinates: [p.lon, p.lat] } };
      showPopup(f);
    });
  }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 6000);
  }

  // ---------- load ----------
  async function loadJSON(name) {
    try {
      const r = await fetch(`data/${name}.json?t=${Math.floor(Date.now() / 6e5)}`);
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) {
      console.warn("Could not load", name, e);
      return null;
    }
  }

  async function load() {
    const [air, ch4, fires, meta] = await Promise.all(["air", "methane", "fires", "meta"].map(loadJSON));
    state.air = air?.points || [];
    state.plumes = ch4?.plumes || [];
    state.hotspots = fires?.hotspots || [];
    state.incidents = fires?.incidents || [];
    state.meta = meta;
    if (!air) toast("Air quality data is unavailable right now.");
  }

  buildControls();
  const ready = new Promise((res) => map.on("load", res));
  Promise.all([load(), ready]).then(() => {
    addLayers();
    renderStatic();
    renderAir();
    renderStats();
    renderUpdated();
    if (!reduced) map.flyTo({ ...HOME, duration: 3500, curve: 1.2 });
    setInterval(renderUpdated, 60000);
  });
})();
