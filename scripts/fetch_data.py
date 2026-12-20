"""Fetch live air quality and methane data for Australia and write JSON for the site.

Runs hourly in GitHub Actions (and locally via start.bat). Standard library only.

Outputs (in site/data/):
  air.json      - NSW EPA monitoring stations + modelled readings for the rest of Australia
  methane.json  - satellite-detected methane plumes (Carbon Mapper)
  meta.json     - generation time, source status, NASA satellite layer dates
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT = Path(os.environ.get("AAW_OUT") or Path(__file__).resolve().parent.parent / "site" / "data")
UA = {"User-Agent": "aus-air-watch/1.0 (open data dashboard)"}

# --- Air quality categories -------------------------------------------------
# Five bands used by NSW (Good, Fair, Poor, Very poor, Extremely poor).
# Hourly thresholds, upper bound of each band except the last.
CATEGORIES = ["Good", "Fair", "Poor", "Very poor", "Extremely poor"]
BANDS = {
    "pm25": [25, 50, 100, 300],   # µg/m³
    "pm10": [50, 100, 200, 600],  # µg/m³
    "o3":   [5.4, 8, 12, 16],     # pphm
    "no2":  [8, 12, 18, 36],      # pphm (upper bands approximate)
}

# Unit conversions from µg/m³ (25 °C, 1 atm) to the units NSW reports
UG_TO_PPHM = {"no2": 1 / 18.8, "o3": 1 / 19.6, "so2": 1 / 26.2}
UG_TO_PPM_CO = 1 / 1145.0

NSW_PARAMS = {"PM2.5": "pm25", "PM10": "pm10", "NO2": "no2", "OZONE": "o3", "SO2": "so2", "CO": "co"}

# Places outside NSW covered by the Open-Meteo model (CAMS, ~40 km grid)
MODEL_PLACES = [
    ("Melbourne", "VIC", -37.81, 144.96), ("Geelong", "VIC", -38.15, 144.36),
    ("Ballarat", "VIC", -37.56, 143.85), ("Bendigo", "VIC", -36.76, 144.28),
    ("Latrobe Valley", "VIC", -38.24, 146.40), ("Mildura", "VIC", -34.19, 142.16),
    ("Shepparton", "VIC", -36.38, 145.40), ("Warrnambool", "VIC", -38.38, 142.48),
    ("Brisbane", "QLD", -27.47, 153.03), ("Gold Coast", "QLD", -28.02, 153.40),
    ("Sunshine Coast", "QLD", -26.65, 153.09), ("Toowoomba", "QLD", -27.56, 151.95),
    ("Rockhampton", "QLD", -23.38, 150.51), ("Gladstone", "QLD", -23.84, 151.26),
    ("Mackay", "QLD", -21.14, 149.19), ("Townsville", "QLD", -19.26, 146.82),
    ("Cairns", "QLD", -16.92, 145.77), ("Mount Isa", "QLD", -20.73, 139.49),
    ("Moranbah", "QLD", -22.00, 148.05), ("Emerald", "QLD", -23.53, 148.16),
    ("Adelaide", "SA", -34.93, 138.60), ("Port Pirie", "SA", -33.19, 138.02),
    ("Whyalla", "SA", -33.03, 137.58), ("Port Augusta", "SA", -32.49, 137.77),
    ("Mount Gambier", "SA", -37.83, 140.78),
    ("Perth", "WA", -31.95, 115.86), ("Bunbury", "WA", -33.33, 115.64),
    ("Collie", "WA", -33.36, 116.16), ("Albany", "WA", -35.02, 117.88),
    ("Kalgoorlie", "WA", -30.75, 121.47), ("Geraldton", "WA", -28.77, 114.61),
    ("Karratha", "WA", -20.74, 116.85), ("Port Hedland", "WA", -20.31, 118.58),
    ("Broome", "WA", -17.96, 122.24),
    ("Hobart", "TAS", -42.88, 147.33), ("Launceston", "TAS", -41.44, 147.14),
    ("Devonport", "TAS", -41.18, 146.35), ("Burnie", "TAS", -41.05, 145.91),
    ("Darwin", "NT", -12.46, 130.84), ("Katherine", "NT", -14.47, 132.26),
    ("Alice Springs", "NT", -23.70, 133.88), ("Tennant Creek", "NT", -19.65, 134.19),
    ("Canberra", "ACT", -35.28, 149.13),
]
# Used only if the NSW EPA feed is down
NSW_FALLBACK = [
    ("Sydney", "NSW", -33.87, 151.21), ("Newcastle", "NSW", -32.93, 151.78),
    ("Wollongong", "NSW", -34.42, 150.89), ("Muswellbrook", "NSW", -32.26, 150.89),
    ("Wagga Wagga", "NSW", -35.12, 147.37), ("Dubbo", "NSW", -32.25, 148.60),
    ("Broken Hill", "NSW", -31.95, 141.45), ("Tamworth", "NSW", -31.09, 150.93),
]

# IPCC source categories used by Carbon Mapper
SECTORS = {
    "1B1a": "Coal mining", "1B2": "Oil & gas", "1B2a": "Oil & gas", "1B2b": "Oil & gas",
    "1B2c": "Oil & gas", "1A1": "Power generation", "6A": "Landfill / waste",
    "6B": "Wastewater", "4B": "Livestock", "3A": "Livestock", "4A": "Livestock",
}

GIBS_LAYERS = {
    "fires": "VIIRS_NOAA20_Thermal_Anomalies_375m_All",
}


def get(url, data=None, timeout=60):
    headers = dict(UA)
    if data is not None:
        data = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def get_json(url, data=None, timeout=60):
    return json.loads(get(url, data, timeout))


def category_index(key, value):
    if value is None or key not in BANDS:
        return None
    for i, limit in enumerate(BANDS[key]):
        if value < limit:
            return i
    return 4


def norm_category(text):
    if not text:
        return None
    t = text.strip().lower()
    for i, c in enumerate(CATEGORIES):
        if t == c.lower():
            return i
    return None


def overall(values, given=None):
    idx = [category_index(k, v) for k, v in values.items()]
    idx += given or []
    idx = [i for i in idx if i is not None]
    return max(idx) if idx else None


# --- NSW EPA ----------------------------------------------------------------
def fetch_nsw():
    base = "https://data.airquality.nsw.gov.au/api/Data/"
    sites = get_json(base + "get_SiteDetails")
    site_by_id = {s["Site_Id"]: s for s in sites if s.get("Latitude") and s.get("Longitude")}

    # NSW reports in local time (AEST/AEDT). Ask for today only, plus yesterday in the
    # first hours after midnight. The API is slow, so query small batches in parallel.
    local_now = datetime.now(timezone.utc) + timedelta(hours=10)
    start = local_now - timedelta(days=1) if local_now.hour < 4 else local_now
    ids = list(site_by_id)
    batches = [ids[i:i + 8] for i in range(0, len(ids), 8)]

    def run(batch):
        body = {
            "Parameters": list(NSW_PARAMS),
            "Sites": batch,
            "StartDate": start.strftime("%Y-%m-%d"),
            "EndDate": (local_now + timedelta(days=1)).strftime("%Y-%m-%d"),
            "Categories": ["Averages"],
            "SubCategories": ["Hourly"],
            "Frequency": ["Hourly average"],
        }
        for attempt in range(3):
            try:
                return get_json(base + "get_Observations", body, timeout=240)
            except Exception as e:
                err = e
                time.sleep(5 * (attempt + 1))
        print(f"NSW batch {batch[0]}.. failed: {err}", file=sys.stderr)
        return []

    with ThreadPoolExecutor(max_workers=6) as pool:
        rows = [r for part in pool.map(run, batches) for r in part]

    latest = {}  # (site, key) -> row
    for r in rows:
        p = r.get("Parameter") or {}
        key = NSW_PARAMS.get(p.get("ParameterCode"))
        if not key or p.get("Frequency") != "Hourly average" or r.get("Value") is None:
            continue
        stamp = (r["Date"], int(r["Hour"]))
        k = (r["Site_Id"], key)
        if k not in latest or stamp > latest[k][0]:
            latest[k] = (stamp, r)

    if not latest:
        raise RuntimeError("NSW feed returned no readings")
    newest = max(v[0] for v in latest.values())

    stations = {}
    for (sid, key), (stamp, r) in latest.items():
        site = site_by_id.get(sid)
        if not site:
            continue
        # Drop readings more than 3 hours behind the newest in the feed
        age_h = (datetime.strptime(newest[0], "%Y-%m-%d") - datetime.strptime(stamp[0], "%Y-%m-%d")).days * 24 + newest[1] - stamp[1]
        if age_h > 3:
            continue
        st = stations.setdefault(sid, {
            "id": f"nsw-{sid}",
            "name": site["SiteName"].title(),
            "region": site.get("Region") or "NSW",
            "state": "NSW",
            "source": "station",
            "lat": round(float(site["Latitude"]), 4),
            "lon": round(float(site["Longitude"]), 4),
            "values": {}, "_given": [], "_stamp": stamp, "time_label": r.get("HourDescription"),
        })
        st["values"][key] = round(float(r["Value"]), 2)
        g = norm_category(r.get("AirQualityCategory"))
        if g is not None:
            st["_given"].append(g)
        if stamp > st["_stamp"]:
            st["_stamp"], st["time_label"] = stamp, r.get("HourDescription")

    out = []
    for st in stations.values():
        st["category"] = overall(st["values"], st.pop("_given"))
        d, h = st.pop("_stamp")
        st["date"] = d
        st["hour_end"] = h
        out.append(st)
    return out, f"{newest[0]} {newest[1]:02d}:00 local"


# --- Other state networks ------------------------------------------------------
QLD_PARAMS = {"Particle PM2.5": ("pm25", 1), "Particle PM10": ("pm10", 1), "Nitrogen dioxide": ("no2", 100),
              "Ozone": ("o3", 100), "Sulfur dioxide": ("so2", 100), "Carbon monoxide": ("co", 1)}  # ppm -> pphm


def station(id_, name, region, state, lat, lon, values, time_label, network):
    values = {k: v for k, v in values.items() if v is not None and v >= 0}
    return {"id": id_, "name": name, "region": region, "state": state, "source": "station", "network": network,
            "lat": round(lat, 4), "lon": round(lon, 4), "values": values, "time_label": time_label,
            "category": overall({k: v for k, v in values.items() if k in BANDS})}


def fetch_qld():
    """Queensland Department of Environment hourly feed (XML)."""
    import xml.etree.ElementTree as ET
    root = ET.fromstring(get("https://apps.des.qld.gov.au/air-quality/xml/feed.php?category=1&region=ALL"))
    out = []
    for region in root.iter("region"):
        for s in region.iter("station"):
            vals = {}
            for m in s.iter("measurement"):
                p = QLD_PARAMS.get(m.get("name"))
                if p and (m.text or "").strip():
                    try:
                        vals[p[0]] = round(float(m.text) * p[1], 2)
                    except ValueError:
                        pass
            if not vals:
                continue
            hour = int(s.get("measurementhour") or 0)
            out.append(station("qld-" + re.sub(r"\W+", "-", s.get("name").lower()), s.get("name"), region.get("name"), "QLD",
                               float(s.get("latitude")), float(s.get("longitude")), vals,
                               f"{hour - 1:02d}:00–{hour:02d}:00, {s.get('measurementdate')}", "Queensland Government"))
    return out


def fetch_act():
    """ACT Health hourly data (Socrata open data)."""
    rows = get_json("https://www.data.act.gov.au/resource/94a5-zqnn.json?$limit=30&$order=datetime%20DESC")
    latest = {}
    for r in rows:
        latest.setdefault(r["name"], r)
    out = []
    for name, r in latest.items():
        age = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=11) - datetime.fromisoformat(r["datetime"][:19])
        if age > timedelta(hours=8):
            continue
        f = lambda k, mult=1: None if r.get(k) in (None, "") else round(float(r[k]) * mult, 2)
        pm25 = f("pm2_5_1_hr") or f("pm2_5")
        out.append(station("act-" + name.lower(), name, "Canberra", "ACT", float(r["gps"]["latitude"]), float(r["gps"]["longitude"]),
                           {"pm25": pm25, "pm10": f("pm10_1_hr") or f("pm10"), "no2": f("no2", 100), "o3": f("o3_1hr", 100), "co": f("co")},
                           r["datetime"][11:16] + ", " + r["datetime"][:10], "ACT Health"))
    return out


def fetch_tas():
    """EPA Tasmania BLANkET network: PM2.5/PM10 every 10 minutes (indicative)."""
    text = get("https://epa.tas.gov.au/air/live/epa_tas_latest_particle_data.txt").decode("latin1")
    out = []
    for line in text.splitlines():
        if line.startswith("#") or not line.strip():
            continue
        p = [x.strip() for x in line.split(",")]
        if len(p) < 8 or p[2] == "-99":
            continue
        try:
            pm25, pm10, lat, lon = float(p[2]), float(p[3]), float(p[4]), float(p[5])
        except ValueError:
            continue
        hhmm = p[1].zfill(6)
        out.append(station("tas-" + p[0].lower(), p[7], "Tasmania", "TAS", lat, lon, {"pm25": pm25, "pm10": pm10},
                           f"{hhmm[:2]}:{hhmm[2:4]} AEST", "EPA Tasmania"))
    return out


def near(lat, lon, pts, km):
    return any(((lat - p["lat"]) * 111) ** 2 + ((lon - p["lon"]) * 111 * 0.85) ** 2 < km * km for p in pts)


# --- Open-Meteo model --------------------------------------------------------
def fetch_model(places):
    q = {
        "latitude": ",".join(str(p[2]) for p in places),
        "longitude": ",".join(str(p[3]) for p in places),
        "current": "pm2_5,pm10,nitrogen_dioxide,ozone,sulphur_dioxide,carbon_monoxide,methane",
        "timezone": "GMT",
    }
    data = get_json("https://air-quality-api.open-meteo.com/v1/air-quality?" + urllib.parse.urlencode(q))
    if isinstance(data, dict):
        data = [data]
    out = []
    for (name, state, lat, lon), d in zip(places, data):
        c = d.get("current") or {}

        def val(k, f=1.0, nd=2):
            v = c.get(k)
            return None if v is None else round(v * f, nd)

        values = {
            "pm25": val("pm2_5"), "pm10": val("pm10"),
            "no2": val("nitrogen_dioxide", UG_TO_PPHM["no2"]),
            "o3": val("ozone", UG_TO_PPHM["o3"]),
            "so2": val("sulphur_dioxide", UG_TO_PPHM["so2"]),
            "co": val("carbon_monoxide", UG_TO_PPM_CO, 3),
            "ch4": val("methane", 1.0, 0),
        }
        values = {k: v for k, v in values.items() if v is not None}
        out.append({
            "id": "model-" + re.sub(r"\W+", "-", name.lower()),
            "name": name, "region": state, "state": state, "source": "model",
            "lat": lat, "lon": lon, "values": values,
            "category": overall({k: v for k, v in values.items() if k in BANDS}),
            "time_utc": c.get("time"),
        })
    return out


# --- Pollution fields: gap-free model grid over Australia ----------------------
GRID_LATS = [round(-44 + 1.5 * i, 2) for i in range(24)]    # -44 .. -9.5
GRID_LONS = [round(112 + 1.5 * i, 2) for i in range(29)]    # 112 .. 154
GRID_VARS = {"aod": "aerosol_optical_depth", "pm25": "pm2_5", "no2": "nitrogen_dioxide",
             "co": "carbon_monoxide", "ch4": "methane", "dust": "dust"}


def fetch_grid():
    """CAMS model values on a 1.5° grid. ~670 points, so it refreshes every 3 hours, not hourly."""
    pts = [(la, lo) for la in GRID_LATS for lo in GRID_LONS]
    values = {k: [] for k in GRID_VARS}
    stamp = None
    for i in range(0, len(pts), 100):
        chunk = pts[i:i + 100]
        q = {"latitude": ",".join(str(p[0]) for p in chunk), "longitude": ",".join(str(p[1]) for p in chunk),
             "current": ",".join(GRID_VARS.values()), "timezone": "GMT"}
        url = "https://air-quality-api.open-meteo.com/v1/air-quality?" + urllib.parse.urlencode(q)
        # Free tier allows ~600 location-calls a minute, so pace the chunks
        if i:
            time.sleep(15)
        for attempt in range(3):
            try:
                data = get_json(url, timeout=120)
                break
            except urllib.error.HTTPError as e:
                if e.code != 429 or attempt == 2:
                    raise
                time.sleep(65)
        if isinstance(data, dict):
            data = [data]
        for d in data:
            c = d.get("current") or {}
            stamp = stamp or c.get("time")
            for k, v in GRID_VARS.items():
                x = c.get(v)
                values[k].append(None if x is None else round(x, 3 if k == "aod" else 1))
    rows = len(GRID_LATS)
    fields = {k: [v[r * len(GRID_LONS):(r + 1) * len(GRID_LONS)] for r in range(rows)] for k, v in values.items()}
    return {"time_utc": stamp, "lats": GRID_LATS, "lons": GRID_LONS, "fields": fields}


def grid_is_fresh(now):
    try:
        g = json.loads((OUT / "grid.json").read_text(encoding="utf8"))
        return now - datetime.fromisoformat(g["generated"]) < timedelta(hours=2, minutes=50)
    except Exception:
        return False


# --- Carbon Mapper methane plumes ---------------------------------------------
def fetch_plumes():
    base = "https://api.carbonmapper.org/api/v1/catalog/plumes/annotated"
    plumes, offset = [], 0
    while True:
        q = [("plume_gas", "CH4"), ("limit", 1000), ("offset", offset), ("sort", "desc"),
             ("bbox", 112), ("bbox", -44), ("bbox", 154), ("bbox", -10)]
        d = get_json(base + "?" + urllib.parse.urlencode(q), timeout=90)
        items = d.get("items") or []
        for i in items:
            g = i.get("geometry_json") or {}
            if g.get("type") != "Point" or i.get("status") != "published":
                continue
            lon, lat = g["coordinates"][:2]
            emission = None if i.get("hide_emission") else i.get("emission_auto")
            sector = i.get("sector") or ""
            plumes.append({
                "id": i["plume_id"],
                "lat": round(lat, 5), "lon": round(lon, 5),
                "time": i.get("scene_timestamp"),
                "emission": None if emission is None else round(emission),
                "uncertainty": None if i.get("emission_uncertainty_auto") is None or emission is None
                else round(i["emission_uncertainty_auto"]),
                "sector": SECTORS.get(sector, SECTORS.get(sector[:3], "Other / unknown")),
                "sector_code": sector,
                "platform": i.get("platform"),
                "wind": None if i.get("wind_speed_avg_auto") is None else round(i["wind_speed_avg_auto"], 1),
            })
        offset += len(items)
        if not items or offset >= (d.get("bbox_count") or d.get("total_count") or 0) or offset > 20000:
            break
    return plumes


# --- Fires --------------------------------------------------------------------
def fetch_hotspots():
    """Digital Earth Australia satellite hotspots (last ~72 h), thinned for the browser."""
    d = get_json("https://hotspots.dea.ga.gov.au/data/recent-hotspots.json", timeout=180)
    cells = {}
    for f in d.get("features") or []:
        p = f.get("properties") or {}
        lat, lon = p.get("latitude"), p.get("longitude")
        if lat is None or lon is None or (p.get("confidence") or 0) < 50:
            continue
        t = p.get("datetime") or p.get("start_dt")
        key = (round(lat * 50), round(lon * 50))  # ~2 km cells
        cur = cells.get(key)
        if cur is None or (t or "") > (cur["time"] or ""):
            power = p.get("power")
            cells[key] = {
                "lat": round(lat, 4), "lon": round(lon, 4), "time": t,
                "power": None if power is None else round(power, 1),
                "satellite": p.get("satellite"), "state": p.get("australian_state"),
                "confidence": p.get("confidence"),
            }
    return sorted(cells.values(), key=lambda h: h["time"] or "")


def fetch_rfs():
    """NSW Rural Fire Service major incidents."""
    d = get_json("https://www.rfs.nsw.gov.au/feeds/majorIncidents.json")
    out = []
    for f in d.get("features") or []:
        g = f.get("geometry") or {}
        if g.get("type") == "GeometryCollection":
            g = next((x for x in g.get("geometries", []) if x.get("type") == "Point"), {})
        if g.get("type") != "Point":
            continue
        p = f.get("properties") or {}
        fields = {}
        for part in re.split(r"<br\s*/?>", p.get("description") or ""):
            if ":" in part:
                k, v = part.split(":", 1)
                fields[k.strip().upper()] = re.sub(r"<[^>]+>", "", v).strip()
        out.append({
            "title": p.get("title"),
            "lon": round(g["coordinates"][0], 5), "lat": round(g["coordinates"][1], 5),
            "alert": fields.get("ALERT LEVEL") or p.get("category"),
            "location": fields.get("LOCATION"), "status": fields.get("STATUS"),
            "type": fields.get("TYPE"), "size": fields.get("SIZE"),
            "agency": fields.get("RESPONSIBLE AGENCY"), "updated": fields.get("UPDATED"),
        })
    return out


# --- NASA GIBS layer dates -----------------------------------------------------
def fetch_gibs_dates():
    xml = get("https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/1.0.0/WMTSCapabilities.xml", timeout=120).decode("utf8")
    dates = {}
    for key, layer in GIBS_LAYERS.items():
        m = re.search(r"<ows:Identifier>" + re.escape(layer) + r"</ows:Identifier>.*?<Default>(.*?)</Default>", xml, re.S)
        if m:
            dates[key] = m.group(1)
    return dates


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc).replace(microsecond=0)
    status = {}

    stations, nsw_time = [], None
    try:
        stations, nsw_time = fetch_nsw()
        status["nsw"] = {"ok": True, "count": len(stations), "as_of": nsw_time}
    except Exception as e:  # keep going with the other sources
        status["nsw"] = {"ok": False, "error": str(e)[:200]}
        print("NSW EPA failed:", e, file=sys.stderr)

    for st in stations:
        st["network"] = "NSW EPA"
    for key, fn in (("qld", fetch_qld), ("act", fetch_act), ("tas", fetch_tas)):
        try:
            got = fn()
            stations += got
            status[key] = {"ok": True, "count": len(got)}
        except Exception as e:
            status[key] = {"ok": False, "error": str(e)[:200]}
            print(key, "failed:", e, file=sys.stderr)

    # Model estimates only where there's no real station nearby
    places = [p for p in MODEL_PLACES + ([] if any(s["state"] == "NSW" for s in stations) else NSW_FALLBACK)
              if not near(p[2], p[3], stations, 30)]
    try:
        model = fetch_model(places)
        status["model"] = {"ok": True, "count": len(model), "as_of": model[0].get("time_utc") if model else None}
    except Exception as e:
        model = []
        status["model"] = {"ok": False, "error": str(e)[:200]}
        print("Open-Meteo failed:", e, file=sys.stderr)

    if grid_is_fresh(now):
        status["grid"] = {"ok": True, "skipped": "refreshes every 3 hours"}
    else:
        try:
            grid = fetch_grid()
            grid["generated"] = now.isoformat()
            (OUT / "grid.json").write_text(json.dumps(grid, separators=(",", ":")), encoding="utf8")
            status["grid"] = {"ok": True, "as_of": grid["time_utc"]}
        except Exception as e:
            status["grid"] = {"ok": False, "error": str(e)[:200]}
            print("grid failed:", e, file=sys.stderr)

    try:
        plumes = fetch_plumes()
        status["methane"] = {"ok": True, "count": len(plumes)}
    except Exception as e:
        plumes = None
        status["methane"] = {"ok": False, "error": str(e)[:200]}
        print("Carbon Mapper failed:", e, file=sys.stderr)

    fires = {}
    for key, fn in (("hotspots", fetch_hotspots), ("incidents", fetch_rfs)):
        try:
            fires[key] = fn()
            status[key] = {"ok": True, "count": len(fires[key])}
        except Exception as e:
            status[key] = {"ok": False, "error": str(e)[:200]}
            print(key, "failed:", e, file=sys.stderr)

    try:
        gibs = fetch_gibs_dates()
    except Exception as e:
        gibs = {}
        print("GIBS failed:", e, file=sys.stderr)

    if not stations and not model:
        sys.exit("No air quality data from any source; leaving previous files in place.")

    (OUT / "air.json").write_text(json.dumps({"generated": now.isoformat(), "points": stations + model},
                                             ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    if plumes is not None:
        (OUT / "methane.json").write_text(json.dumps({"generated": now.isoformat(), "plumes": plumes},
                                                     ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    if fires:
        prev = {}
        try:
            prev = json.loads((OUT / "fires.json").read_text(encoding="utf8"))
        except Exception:
            pass
        (OUT / "fires.json").write_text(json.dumps({
            "generated": now.isoformat(),
            "hotspots": fires.get("hotspots", prev.get("hotspots", [])),
            "incidents": fires.get("incidents", prev.get("incidents", [])),
        }, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    (OUT / "meta.json").write_text(json.dumps({"generated": now.isoformat(), "sources": status, "gibs_dates": gibs},
                                              ensure_ascii=False, indent=1), encoding="utf8")
    print(json.dumps(status, indent=1))


if __name__ == "__main__":
    main()
