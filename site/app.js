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
  // Plain-language guide, shown in the panel and in popups
  const ABOUT = {
    pm25: ["Fine particles (PM2.5)", "Specks under 2.5 micrometres, about 1/30 the width of a hair. Mostly smoke (bushfires, burn-offs, wood heaters), vehicle exhaust and industry. Small enough to reach deep into the lungs and the bloodstream, so it's the pollutant most tied to health harm."],
    pm10: ["Coarse particles (PM10)", "Particles under 10 micrometres: dust, sea salt, pollen and soot, plus all of PM2.5. High PM10 usually means dust storms, mining, quarrying, construction or unsealed roads. Irritates the nose, throat and airways."],
    o3: ["Ozone (O₃)", "Not emitted directly. It forms when sunlight cooks traffic and industrial fumes, so it peaks on hot, still afternoons, often downwind of cities. Irritates the lungs and sets off asthma."],
    no2: ["Nitrogen dioxide (NO₂)", "A brownish gas from burning fuel: mostly traffic, plus power stations and gas heating and cooking. A good marker of traffic pollution. Inflames the airways and helps form ozone and fine particles."],
    so2: ["Sulfur dioxide (SO₂)", "From burning coal and oil that contain sulfur, and from metal smelters (Mount Isa, Port Pirie). Irritates the airways and turns into sulfate particles and acid rain."],
    co: ["Carbon monoxide (CO)", "A colourless gas from incomplete burning: vehicles, fires, wood heaters. It cuts the blood's ability to carry oxygen; outdoors it rarely gets high except near fires or very heavy traffic."],
    ch4: ["Methane (CH₄)", "A potent greenhouse gas, about 80 times stronger than CO₂ over 20 years. Harmless to breathe at outdoor levels; it matters for climate. In Australia it comes mainly from coal mines, livestock, gas production and landfill."],
    aod: ["Smoke & haze (aerosol optical depth)", "How much sunlight is blocked by particles in the whole column of air: smoke, dust, haze. Above about 0.3 the sky looks hazy. A smoke plume can be high up even when the air at ground level is fine."],
    dust: ["Dust", "Mineral dust near the ground, lifted from dry inland soils by wind. Big dust events push PM10 (and PM2.5) far above the standard."],
  };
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
  const state = { pollutant: "overall", showModel: true, air: [], plumes: [], hotspots: [], incidents: [], meta: null,
    grid: null, field: "none", plumeDays: 90, tab: "air", region: "all" };
  const HOME = { center: [134, -27], zoom: innerWidth < 760 ? 2.3 : 3.1 };
  const $ = (id) => document.getElementById(id);

  // ---------- map ----------
  const GIBS = (layer, tms, date) =>
    `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${layer}/default/${date || "default"}/${tms}/{z}/{y}/{x}.png`;
  // Pollution fields from the CAMS model grid (data/grid.json). Daily satellite swaths were too gappy.
  // Clean air stays transparent; colour builds as values rise
  const WARM = [[0, [240, 200, 80, 0]], [0.2, [240, 200, 80, 0]], [0.35, [240, 190, 80, 0.3]], [0.6, [236, 140, 60, 0.55]], [0.85, [214, 80, 50, 0.7]], [1, [150, 40, 90, 0.82]]];
  const FIELDS = {
    none: { label: "Off" },
    aod: { label: "Smoke & haze", unit: "aerosol optical depth", min: 0, max: 0.6, ramp: WARM, dp: 2 },
    pm25: { label: "PM2.5", unit: "µg/m³", min: 0, max: 50, ramp: WARM, dp: 0 },
    dust: { label: "Dust", unit: "µg/m³", min: 0, max: 250, ramp: [[0, [210, 160, 90, 0]], [0.1, [210, 160, 90, 0.3]], [1, [170, 90, 40, 0.8]]], dp: 0 },
    no2: { label: "NO₂", unit: "µg/m³", min: 0, max: 8, ramp: [[0, [120, 160, 255, 0]], [0.15, [120, 160, 255, 0.3]], [0.6, [190, 110, 230, 0.6]], [1, [240, 80, 160, 0.8]]], dp: 1 },
    co: { label: "CO", unit: "µg/m³", min: 60, max: 200, ramp: WARM, dp: 0 },
    ch4: { label: "Methane", unit: "µg/m³ (relative)", auto: true, ramp: [[0, [40, 80, 140, 0.35]], [0.5, [95, 212, 230, 0.5]], [1, [235, 250, 255, 0.75]]], dp: 0 },
  };
  const FIRES_WMS = "https://gibs.earthdata.nasa.gov/wms/epsg3857/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1" +
    "&LAYERS=VIIRS_NOAA20_Thermal_Anomalies_375m_All&STYLES=&FORMAT=image%2Fpng&TRANSPARENT=true&SRS=EPSG%3A3857" +
    "&WIDTH=256&HEIGHT=256&BBOX={bbox-epsg-3857}";

  // Basemap: OpenFreeMap "dark" vector tiles (free, no key): crisp labels, fast to draw.
  // NASA Black Marble (Earth at night) stays available as an option, and as the fallback.
  const NIGHT = {
    type: "raster", tileSize: 256, maxzoom: 8,
    tiles: [GIBS("VIIRS_Black_Marble", "GoogleMapsCompatible_Level8")],
    attribution: 'Imagery <a href="https://earthdata.nasa.gov/gibs">NASA GIBS</a> · Black Marble',
  };
  // Our layers sit under place names and borders, so you can always see where you are
  let DATA_BEFORE = "boundary_state", FIELD_BEFORE = "waterway";

  async function buildStyle() {
    try {
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 8000);
      const st = await (await fetch("https://tiles.openfreemap.org/styles/dark", { signal: ctl.signal })).json();
      st.sources.night = NIGHT;
      // drop the shaded-relief raster (slow, and muddy under our colours)
      st.layers = st.layers.filter((l) => l.source !== "ne2_shaded");
      delete st.sources.ne2_shaded;
      const water = st.layers.findIndex((l) => l.id === "water");
      st.layers.splice(water + 1, 0, { id: "night", type: "raster", source: "night", layout: { visibility: "none" },
        paint: { "raster-brightness-max": 0.85, "raster-saturation": -0.3 } });
      for (const l of st.layers) {
        if (l.id === "background") l.paint = { "background-color": "#17242a" };
        if (l.id === "water") l.paint = { ...l.paint, "fill-color": "#070c0f" };
      }
      return st;
    } catch (e) {
      console.warn("Vector basemap unavailable, using NASA imagery", e);
      DATA_BEFORE = FIELD_BEFORE = undefined;
      return { version: 8, sources: { night: NIGHT },
        layers: [{ id: "background", type: "background", paint: { "background-color": "#0b1214" } },
          { id: "night", type: "raster", source: "night", paint: { "raster-brightness-max": 0.8, "raster-saturation": -0.3 } }] };
    }
  }

  const BOUNDS = [[88, -56], [182, 4]]; // keeps the flat map around Australia
  const map = new maplibregl.Map({
    container: "map", style: { version: 8, sources: {}, layers: [] }, center: HOME.center, zoom: HOME.zoom, minZoom: 1.5, maxZoom: 14,
    attributionControl: { compact: true }, renderWorldCopies: false, maxBounds: BOUNDS,
    pixelRatio: Math.min(devicePixelRatio || 1, 2), // 3x phone screens triple the drawing work for no visible gain
    dragRotate: false, pitchWithRotate: false, touchPitch: false, // north stays up: much easier to find your way
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  const styleReady = Promise.all([buildStyle(), new Promise((r) => map.once("load", r))])
    .then(([st]) => new Promise((res) => { map.once("style.load", res); map.setStyle(st, { diff: false }); }));

  const empty = { type: "FeatureCollection", features: [] };

  function addLayers() {
    const add = (l) => map.addLayer(l, DATA_BEFORE);
    map.addSource("sat-fires", { type: "raster", tileSize: 256, tiles: [FIRES_WMS], maxzoom: 9,
      attribution: 'Fires <a href="https://earthdata.nasa.gov/gibs">NASA VIIRS</a>' });
    add({ id: "sat-fires", type: "raster", source: "sat-fires", layout: { visibility: "none" } });

    // Methane plumes
    map.addSource("methane", { type: "geojson", data: empty });
    const plumeR = ["interpolate", ["linear"], ["sqrt", ["coalesce", ["get", "emission"], 200]], 10, 3, 30, 6, 70, 12, 110, 18];
    // Recent plumes bright, older ones faded
    const fade = (a, b) => ["interpolate", ["linear"], ["get", "days"], 0, a, 365, b];
    add({ id: "methane-glow", type: "circle", source: "methane",
      paint: { "circle-radius": ["*", plumeR, 2.2], "circle-color": "#5fd4e6", "circle-opacity": fade(0.18, 0.03), "circle-blur": 1 } });
    add({ id: "methane", type: "circle", source: "methane",
      paint: { "circle-radius": plumeR, "circle-color": "#5fd4e6", "circle-opacity": fade(0.75, 0.2),
        "circle-stroke-color": "#bff4fb", "circle-stroke-width": 1, "circle-stroke-opacity": fade(0.9, 0.25) } });

    // Fire hotspots (older = dimmer)
    map.addSource("hotspots", { type: "geojson", data: empty });
    add({ id: "hotspots", type: "circle", source: "hotspots",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.6, 8, 4, 12, 7],
        "circle-color": ["interpolate", ["linear"], ["get", "age"], 0, "#ffd166", 24, "#ff6b2c", 72, "#b3261e"],
        "circle-opacity": ["interpolate", ["linear"], ["get", "age"], 0, 0.95, 72, 0.45],
      } });

    // Air quality: stations solid, model estimates as rings
    map.addSource("air", { type: "geojson", data: empty });
    const aqColor = ["step", ["get", "aqi"], BANDS[0].color, 34, BANDS[1].color, 67, BANDS[2].color, 100, BANDS[3].color, 150, BANDS[4].color, 200, BANDS[5].color];
    add({ id: "air-model", type: "circle", source: "air", filter: ["==", ["get", "source"], "model"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 7, 8, 13],
        "circle-color": aqColor, "circle-opacity": 0.22,
        "circle-stroke-color": aqColor, "circle-stroke-width": 2,
      } });
    add({ id: "air-station", type: "circle", source: "air", filter: ["==", ["get", "source"], "station"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4.5, 8, 9],
        "circle-color": aqColor,
        "circle-stroke-color": "#0b1214", "circle-stroke-width": 1.5,
      } });

    // Station names once you zoom in (vector basemap only: it supplies the font)
    if (DATA_BEFORE) add({ id: "air-labels", type: "symbol", source: "air", minzoom: 6.5,
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-offset": [0, 1.1], "text-anchor": "top", "text-optional": true },
      paint: { "text-color": "#cfdad5", "text-halo-color": "#0b1214", "text-halo-width": 1.4 } });

    // NSW RFS incidents
    map.addSource("incidents", { type: "geojson", data: empty });
    add({ id: "incidents", type: "circle", source: "incidents",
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
    return state.air.filter((p) => (state.showModel || p.source === "station") && (state.region === "all" || p.state === state.region));
  }

  function renderAir() {
    const feats = [];
    for (const p of visibleAir()) {
      const aqi = aqiOf(p, state.pollutant);
      if (aqi == null) continue;
      p._aqi = aqi;
      feats.push(pt(p.lon, p.lat, { id: p.id, source: p.source, aqi, name: p.source === "station" ? p.name : `${p.name} (model)` }));
    }
    if (map.getSource("air")) map.getSource("air").setData(fc(feats));
    renderRank();
    renderWorst();
  }

  function renderPlumes() {
    const now = Date.now();
    const feats = [];
    state.plumes.forEach((p, i) => {
      const days = p.time ? (now - Date.parse(p.time)) / 864e5 : 9999;
      if (days <= state.plumeDays) feats.push(pt(p.lon, p.lat, { i, emission: p.emission, days }));
    });
    map.getSource("methane")?.setData(fc(feats));
    const n = $("plumeShown");
    if (n) n.textContent = `${feats.length.toLocaleString("en-AU")} shown`;
  }

  // ---------- pollution field (canvas image over Australia) ----------
  function rampColor(ramp, t) {
    t = Math.max(0, Math.min(1, t));
    for (let i = 1; i < ramp.length; i++) {
      if (t <= ramp[i][0]) {
        const [t0, c0] = ramp[i - 1], [t1, c1] = ramp[i];
        const f = (t - t0) / (t1 - t0 || 1);
        return c0.map((v, k) => v + (c1[k] - v) * f);
      }
    }
    return ramp[ramp.length - 1][1];
  }
  const css = (c) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${c[3].toFixed(2)})`;

  function fieldRange(key) {
    const F = FIELDS[key];
    if (!F.auto) return [F.min, F.max];
    const vals = state.grid.fields[key].flat().filter((v) => v != null).sort((a, b) => a - b);
    return [vals[Math.floor(vals.length * 0.05)], vals[Math.floor(vals.length * 0.97)]];
  }

  function renderField() {
    const key = state.field;
    const legend = $("fieldLegend");
    if (key === "none" || !state.grid?.fields?.[key]) {
      if (map.getLayer("field")) map.setLayoutProperty("field", "visibility", "none");
      legend.hidden = true;
      return;
    }
    const F = FIELDS[key], g = state.grid, grid = g.fields[key];
    const [lo, hi] = fieldRange(key);
    const R = g.lats.length, C = g.lons.length, S = 12;
    const W = (C - 1) * S, H = (R - 1) * S;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d");
    const img = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      const gy = (R - 1) * (1 - y / (H - 1)); // row 0 of the canvas is the northern edge
      const r0 = Math.min(R - 2, Math.floor(gy)), fy = gy - r0;
      for (let x = 0; x < W; x++) {
        const gx = (C - 1) * (x / (W - 1));
        const c0 = Math.min(C - 2, Math.floor(gx)), fx = gx - c0;
        const a = grid[r0][c0], b = grid[r0][c0 + 1], c = grid[r0 + 1][c0], d = grid[r0 + 1][c0 + 1];
        if (a == null || b == null || c == null || d == null) continue;
        const v = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
        const col = rampColor(F.ramp, (v - lo) / (hi - lo || 1));
        // soften the rectangle's edges over about one grid cell
        const edge = Math.min(x, W - 1 - x, y, H - 1 - y) / (S * 1.5);
        const o = (y * W + x) * 4;
        img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = col[3] * 255 * Math.min(1, edge);
      }
    }
    ctx.putImageData(img, 0, 0);
    const w = g.lons[0], e = g.lons[C - 1], s = g.lats[0], n = g.lats[R - 1];
    const coords = [[w, n], [e, n], [e, s], [w, s]];
    const url = cv.toDataURL("image/png");
    if (map.getSource("field")) map.getSource("field").updateImage({ url, coordinates: coords });
    else {
      map.addSource("field", { type: "image", url, coordinates: coords });
      map.addLayer({ id: "field", type: "raster", source: "field", paint: { "raster-resampling": "linear", "raster-fade-duration": 0 } }, FIELD_BEFORE);
    }
    map.setLayoutProperty("field", "visibility", state.tab === "air" ? "visible" : "none");
    legend.hidden = false;
    $("fieldRamp").style.background = `linear-gradient(90deg, ${F.ramp.map(([t, c]) => `${css([c[0], c[1], c[2], Math.max(c[3], 0.35)])} ${t * 100}%`).join(", ")})`;
    $("fieldMin").textContent = lo.toFixed(F.dp);
    $("fieldMax").textContent = hi.toFixed(F.dp) + "+";
    $("fieldLabel").textContent = F.unit;
  }

  function renderStatic() {
    const now = Date.now();
    renderPlumes();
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

    radioGroup($("fields"), Object.entries(FIELDS).map(([k, f]) => [k, f.label]), state.field, (k) => { state.field = k; renderField(); });

    // Methane plumes: how far back to show
    const methaneLabel = document.querySelector('input[data-layer="methane"]').closest("label");
    const range = el("div", { class: "seg seg-small", role: "radiogroup", "aria-label": "Plume age" });
    methaneLabel.after(range, el("p", { class: "fine plume-note", id: "plumeNote" }));
    radioGroup(range, [[90, "Last 90 days"], [365, "12 months"], [99999, "All"]], state.plumeDays, (d) => { state.plumeDays = d; renderPlumes(); });
    range.append(el("span", { class: "hint", id: "plumeShown" }));

    document.querySelectorAll("[data-layer]").forEach((cb) => cb.addEventListener("change", () => setLayer(cb.dataset.layer, cb.checked)));

    document.querySelectorAll("[role=tab]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
    addEventListener("hashchange", () => setTab(location.hash === "#grid" ? "grid" : "air", true));

    $("projBtn").addEventListener("click", () => {
      const globe = map.getProjection()?.type === "globe";
      map.setMaxBounds(globe ? BOUNDS : null);
      map.setProjection({ type: globe ? "mercator" : "globe" });
      $("projBtn").textContent = globe ? "Globe" : "Flat map";
      $("projBtn").setAttribute("aria-pressed", String(!globe));
    });
    $("homeBtn").addEventListener("click", () => map.flyTo({ ...HOME, pitch: 0, bearing: 0, speed: 2 }));
    $("nightBtn").addEventListener("click", () => {
      const on = $("nightBtn").getAttribute("aria-pressed") !== "true";
      $("nightBtn").setAttribute("aria-pressed", String(on));
      if (map.getLayer("night")) map.setLayoutProperty("night", "visibility", on || !DATA_BEFORE ? "visible" : "none");
    });
    $("sheetToggle").addEventListener("click", () => {
      const c = $("panel").classList.toggle("collapsed");
      $("sheetToggle").textContent = c ? "Show" : "Hide";
      $("sheetToggle").setAttribute("aria-expanded", String(!c));
      setTimeout(() => map.resize(), 50);
    });
  }

  function radioGroup(container, options, current, onPick) {
    for (const [value, label] of options) {
      container.append(el("button", { type: "button", role: "radio", "aria-checked": String(value === current), "data-v": String(value),
        onclick: () => {
          container.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v === String(value))));
          onPick(value);
        } }, label));
    }
  }

  // Layer groups; grid.js registers its own
  const GROUPS = { air: ["air-station", "air-model", "air-labels"], methane: ["methane", "methane-glow"] };
  function setLayer(name, on) {
    const ids = GROUPS[name] || [name];
    for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    document.dispatchEvent(new CustomEvent("aaw:layer", { detail: { name, on } }));
  }

  // Each tab shows its own layers
  function setTab(tab, fromHash) {
    state.tab = tab;
    document.querySelectorAll("[role=tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    document.querySelectorAll(".tab").forEach((p) => (p.hidden = p.id !== "tab-" + tab));
    document.querySelectorAll("[data-layer]").forEach((cb) => setLayer(cb.dataset.layer, cb.checked && cb.closest(".tab").id === "tab-" + tab));
    if (map.getLayer("field")) map.setLayoutProperty("field", "visibility", tab === "air" && state.field !== "none" ? "visible" : "none");
    if (!fromHash) history.replaceState(null, "", tab === "grid" ? "#grid" : location.pathname + location.search);
    $("panelBody").scrollTop = 0;
    document.dispatchEvent(new CustomEvent("aaw:tab", { detail: tab }));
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
        el("span", { class: "where" }, p.name, el("small", {}, p.source === "station" ? `${p.region === p.state ? "" : p.region + ", "}${p.state}` : `${p.state} · model`)),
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
      `${p._driver ? POLLUTANTS[p._driver].label + " · " : ""}${p.source === "station" ? `${p.state} station` : p.state + " model estimate"}`);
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
    const coal = state.plumes.filter((p) => p.sector === "Coal mining").length;
    const newest = state.plumes.reduce((a, p) => (p.time && p.time > a ? p.time : a), "");
    const first = state.plumes.reduce((a, p) => (p.time && p.time < a ? p.time : a), "9");
    const fmt = (t, o) => new Date(t).toLocaleDateString("en-AU", o);
    $("ch4Sub").textContent = newest
      ? `since ${fmt(first, { year: "numeric" })} · newest ${fmt(newest, { day: "numeric", month: "short" })} · ${Math.round((coal / Math.max(1, state.plumes.length)) * 100)}% coal mines`
      : "";
    const note = $("plumeNote");
    if (note && newest) note.textContent = `Satellites pass each site only occasionally, and Carbon Mapper publishes detections weeks later. The newest over Australia is from ${fmt(newest, { day: "numeric", month: "long", year: "numeric" })}. Older plumes are faded.`;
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
      s.textContent = v ? new Date(v + "T00:00:00").toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : "";
    });
    if (state.grid?.time_utc) $("fieldTime").textContent = "model " + ago(state.grid.time_utc + "Z");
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
      ? `${p.network || "Monitoring"} station · reading ${p.time_label || ""}`
      : `Model estimate (CAMS) · ${p.time_utc ? new Date(p.time_utc + "Z").toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : ""}`;
    const ll = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    const where = p.source === "station"
      ? `${p.region && p.region !== p.state ? p.region + ", " : ""}${p.state}`
      : `${p.name} area, ${p.state} (≈40 km model cell)`;
    return el("div", { class: "pop" },
      el("h3", {}, p.name), el("p", { class: "meta" }, when),
      el("div", { class: "big" }, el("strong", {}, s), el("span", { class: "pill", style: `background:${b.color}` }, b.name),
        el("span", { class: "meta" }, p._driver ? `driven by ${POLLUTANTS[p._driver].label}` : "")),
      el("table", {}, el("tbody", {}, ...rows,
        el("tr", {}, el("td", {}, "Where"), el("td", { style: "font-family:var(--body)" }, where), el("td")),
        el("tr", {}, el("td", {}, "Location"), el("td", {}, ll), el("td", {}, el("a", { href: `https://www.google.com/maps/search/?api=1&query=${ll}`, target: "_blank", rel: "noopener" }, "map"))))),
      p._driver && ABOUT[p._driver] ? el("p", { class: "note" }, el("b", {}, `${POLLUTANTS[p._driver].label}: `), ABOUT[p._driver][1].split(". ").slice(0, 2).join(". ") + ".") : null,
      p.state === "NSW" && p.source === "station" && p.category != null ? el("p", { class: "note" }, `NSW official category: ${NSW_CATS[p.category]}`) : null,
      p.values.ch4 != null ? el("p", { class: "note" }, `Methane (model): ${p.values.ch4.toLocaleString("en-AU")} µg/m³`) : null);
  }

  function plumePopup(p) {
    if (!p) return null;
    const date = p.time ? new Date(p.time).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "unknown date";
    const days = p.time ? Math.round((Date.now() - Date.parse(p.time)) / 864e5) : null;
    const age = days == null ? "" : days < 60 ? `${days} days ago` : days < 730 ? `${Math.round(days / 30)} months ago` : `${Math.round(days / 365)} years ago`;
    const ll = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    return el("div", { class: "pop" },
      el("h3", {}, `Methane plume · ${date}`), el("p", { class: "meta" }, `${p.sector} · ${age}`),
      el("div", { class: "big" }, el("strong", {}, p.emission != null ? p.emission.toLocaleString("en-AU") : "–"), el("span", { class: "meta" }, "kg of methane per hour")),
      el("table", {}, el("tbody", {},
        p.uncertainty != null ? el("tr", {}, el("td", {}, "Uncertainty"), el("td", {}, `± ${p.uncertainty.toLocaleString("en-AU")} kg/h`), el("td")) : null,
        p.emission != null ? el("tr", {}, el("td", {}, "CO₂ equivalent*"), el("td", {}, `${Math.round(p.emission * 82.5 / 1000).toLocaleString("en-AU")} t/h`), el("td")) : null,
        el("tr", {}, el("td", {}, "Detected by"), el("td", {}, p.platform || "–"), el("td")),
        p.wind != null ? el("tr", {}, el("td", {}, "Wind"), el("td", {}, `${p.wind} m/s`), el("td")) : null,
        el("tr", {}, el("td", {}, "Location"), el("td", {}, ll), el("td")))),
      el("p", { class: "note" },
        el("a", { href: `https://www.google.com/maps/search/?api=1&query=${ll}`, target: "_blank", rel: "noopener" }, "See the site on a satellite map"),
        " · ",
        el("a", { href: "https://data.carbonmapper.org/", target: "_blank", rel: "noopener" }, "Carbon Mapper portal")),
      el("p", { class: "note" }, "One detection at the moment of the overpass, not a continuous rate. Carbon Mapper doesn't name the facility. *20-year warming potential (GWP20 = 82.5)."));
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

  // ---------- getting around: search and state filter ----------
  const STATES = {
    NSW: { name: "New South Wales", b: [[141, -37.5], [153.7, -28.1]] }, VIC: { name: "Victoria", b: [[140.9, -39.2], [150, -33.9]] },
    QLD: { name: "Queensland", b: [[138, -29.2], [153.6, -10.6]] }, SA: { name: "South Australia", b: [[129, -38.1], [141, -26]] },
    WA: { name: "Western Australia", b: [[112.9, -35.2], [129, -13.7]] }, TAS: { name: "Tasmania", b: [[143.8, -43.7], [148.5, -39.5]] },
    NT: { name: "Northern Territory", b: [[129, -26], [138, -10.9]] }, ACT: { name: "Canberra (ACT)", b: [[148.75, -35.6], [149.4, -35.1]] },
  };
  // Handy places that aren't towns, plus the capitals (anything else goes to the Photon geocoder)
  const PLACES = [
    ["Sydney", 151.21, -33.87, "NSW"], ["Melbourne", 144.96, -37.81, "VIC"], ["Brisbane", 153.03, -27.47, "QLD"], ["Perth", 115.86, -31.95, "WA"],
    ["Adelaide", 138.6, -34.93, "SA"], ["Hobart", 147.33, -42.88, "TAS"], ["Darwin", 130.84, -12.46, "NT"], ["Canberra", 149.13, -35.28, "ACT"],
    ["Hunter Valley", 151.0, -32.5, "NSW", 8.5], ["Latrobe Valley", 146.45, -38.2, "VIC", 9], ["Bowen Basin", 148.3, -22.5, "QLD", 7],
    ["Illawarra", 150.85, -34.45, "NSW", 9], ["Gippsland", 146.8, -37.9, "VIC", 7], ["Pilbara", 118.5, -21.6, "WA", 6.5],
    ["Kimberley", 126.0, -17.0, "WA", 6], ["Collie", 116.15, -33.36, "WA", 10], ["Kwinana", 115.79, -32.23, "WA", 11],
    ["Gladstone", 151.26, -23.84, "QLD", 10], ["Mount Isa", 139.49, -20.73, "QLD", 10], ["Port Pirie", 138.02, -33.19, "SA", 11],
    ["Blue Mountains", 150.3, -33.7, "NSW", 9], ["Western Sydney", 150.85, -33.8, "NSW", 10], ["Gold Coast", 153.4, -28.02, "QLD", 10],
  ];
  const searchers = []; // grid.js adds power stations here
  let pin;

  function goTo(item) {
    $("searchList").hidden = true;
    $("search").setAttribute("aria-expanded", "false");
    $("search").value = item.label;
    pin?.remove();
    if (item.bounds) { map.fitBounds(item.bounds, { padding: 30, speed: 2, maxZoom: 9 }); return; }
    if (item.air) { focusPoint(item.air); return; }
    if (item.open) { item.open(); return; }
    map.flyTo({ center: item.at, zoom: item.zoom || 10, speed: 2, essential: true });
    pin = new maplibregl.Marker({ color: "#e3a857", scale: 0.7 }).setLngLat(item.at).addTo(map);
  }

  function localMatches(q) {
    const n = q.toLowerCase();
    const hit = (t) => t.toLowerCase().includes(n);
    const out = [];
    for (const [k, v] of Object.entries(STATES)) if (hit(v.name) || k.toLowerCase() === n) out.push({ label: v.name, kind: "State", bounds: v.b });
    for (const [name, lon, lat, st, z] of PLACES) if (hit(name)) out.push({ label: name, kind: st, at: [lon, lat], zoom: z || 10 });
    for (const p of state.air) if (p.source === "station" && hit(p.name)) out.push({ label: p.name, kind: `Air station · ${p.state}`, air: p });
    for (const f of searchers) out.push(...f(n));
    // names that start with the query first
    return out.sort((a, b) => (b.label.toLowerCase().startsWith(n) - a.label.toLowerCase().startsWith(n))).slice(0, 8);
  }

  function showResults(items) {
    const list = $("searchList");
    list.replaceChildren(...items.map((it, i) => el("li", { role: "option", id: "sr" + i, "aria-selected": String(i === 0),
      onmousedown: (e) => { e.preventDefault(); goTo(it); } }, it.label, el("small", {}, it.kind))));
    list.hidden = !items.length;
    list._items = items;
    $("search").setAttribute("aria-expanded", String(!!items.length));
  }

  let geoTimer, geoSeq = 0;
  function onSearch() {
    const q = $("search").value.trim();
    clearTimeout(geoTimer);
    if (!q) { showResults(Object.entries(STATES).map(([k, v]) => ({ label: v.name, kind: k, bounds: v.b }))); return; }
    const local = localMatches(q);
    showResults(local);
    if (q.length < 3 || local.length >= 6) return;
    // Anything else: towns and suburbs from OpenStreetMap via Photon, limited to Australia
    const seq = ++geoSeq;
    geoTimer = setTimeout(async () => {
      try {
        const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=10&lang=en&bbox=112,-44,154,-10`);
        const j = await r.json();
        if (seq !== geoSeq) return;
        const seen = new Set(local.map((x) => x.label.toLowerCase()));
        const isPlace = (f) => ["place", "boundary"].includes(f.properties.osm_key);
        const feats = (j.features || []).filter((f) => f.properties.countrycode === "AU" && f.properties.osm_key !== "highway").sort((x, y) => isPlace(y) - isPlace(x));
        const geo = feats.filter((f) => {
          const k = `${f.properties.name}|${f.properties.state}`.toLowerCase();
          if (seen.has(k) || seen.has(f.properties.name?.toLowerCase())) return false;
          seen.add(k); seen.add(f.properties.name?.toLowerCase());
          return true;
        }).map((f) => {
          const pr = f.properties, kind = pr.osm_value || "place";
          const zoom = { city: 10, town: 11, village: 12, suburb: 12, hamlet: 12 }[kind] || 11;
          return { label: pr.name, kind: [pr.city !== pr.name ? pr.city : null, pr.state].filter(Boolean).join(", "), at: f.geometry.coordinates, zoom };
        });
        showResults([...local, ...geo].slice(0, 9));
      } catch (e) { /* offline geocoder: local results still work */ }
    }, 300);
  }

  function buildSearch() {
    const inp = $("search");
    inp.addEventListener("input", onSearch);
    inp.addEventListener("focus", () => { inp.select(); onSearch(); });
    inp.addEventListener("blur", () => setTimeout(() => { $("searchList").hidden = true; inp.setAttribute("aria-expanded", "false"); }, 150));
    inp.addEventListener("keydown", (e) => {
      const list = $("searchList"), items = list._items || [];
      const opts = [...list.children];
      let i = opts.findIndex((o) => o.getAttribute("aria-selected") === "true");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        i = (i + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length;
        opts.forEach((o, k) => o.setAttribute("aria-selected", String(k === i)));
        inp.setAttribute("aria-activedescendant", "sr" + i);
      } else if (e.key === "Enter" && items.length) { goTo(items[Math.max(0, i)]); inp.blur(); }
      else if (e.key === "Escape") { inp.blur(); }
    });

    // State filter for the air readings
    radioGroup($("regionFilter"), [["all", "All"], ...Object.keys(STATES).map((k) => [k, k])], "all", (k) => {
      state.region = k;
      renderAir();
      if (k !== "all") map.fitBounds(STATES[k].b, { padding: 30, speed: 2 });
      else map.flyTo({ ...HOME, speed: 2 });
    });

    // Pollutant guide
    const g = $("glossary");
    for (const [k, [title, text]] of Object.entries(ABOUT)) {
      const std = POLLUTANTS[k]?.std;
      g.append(el("details", {}, el("summary", {}, title), el("p", {}, text,
        std ? el("span", { class: "std" }, ` National standard used for the score: ${std} ${POLLUTANTS[k].unit} (1-hour reading compared).`) : null)));
    }
  }

  // ---------- load ----------
  // On GitHub Pages the data lives on the repo's `live` branch, refreshed by a GitHub Action
  const DATA = location.hostname.endsWith("github.io")
    ? `https://raw.githubusercontent.com/${location.hostname.split(".")[0]}/${location.pathname.split("/")[1]}/live/`
    : "data/";
  async function loadJSON(name) {
    try {
      const r = await fetch(`${DATA}${name}.json?t=${Math.floor(Date.now() / 6e5)}`);
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) {
      console.warn("Could not load", name, e);
      return null;
    }
  }

  async function load() {
    const [air, ch4, fires, meta, grid] = await Promise.all(["air", "methane", "fires", "meta", "grid"].map(loadJSON));
    state.grid = grid;
    state.air = air?.points || [];
    state.plumes = ch4?.plumes || [];
    state.hotspots = fires?.hotspots || [];
    state.incidents = fires?.incidents || [];
    state.meta = meta;
    if (!air) toast("Air quality data is unavailable right now.");
  }

  buildControls();
  buildSearch();
  Promise.all([load(), styleReady]).then(() => {
    addLayers();
    renderStatic();
    renderAir();
    renderStats();
    renderUpdated();
    renderField();
    setInterval(renderUpdated, 60000);
    window.AAW.ready = true;
    document.dispatchEvent(new CustomEvent("aaw:ready"));
    setTab(location.hash === "#grid" ? "grid" : "air", true);
  });

  // Shared with grid.js
  window.AAW = { map, el, ago, setLayer, GROUPS, HOME, state, toast, searchers, ready: false, get before() { return DATA_BEFORE; } };
})();
