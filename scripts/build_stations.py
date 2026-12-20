"""Build reference/station_locations.json: map location and capacity for each NEM power station.

Joins AEMO's CDEII generator list (station names) to the Open Electricity facility file
(coordinates, capacity) by fuzzy name match within the same region. Run occasionally, not hourly;
review the printed misses. Stations without a match still count in all totals, just not on the map.
"""

import csv
import io
import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "station_locations.json"
UA = {"User-Agent": "aus-air-watch/1.0 (open data dashboard)"}

STOP = {"power", "station", "plant", "solar", "farm", "wind", "energy", "hub", "park", "project", "battery",
        "bess", "storage", "generator", "generating", "hydro", "gas", "turbine", "facility", "pty", "ltd",
        "the", "and", "units", "unit", "stage", "system", "scheme", "renewable", "landfill", "biogas",
        "peaking", "peaker", "ps", "sf", "wf", "pumps"}


def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120).read()


def toks(s):
    return {t for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in STOP and not t.isdigit()}


def main():
    gens = [r for r in csv.reader(io.StringIO(get("https://nemweb.com.au/Reports/Current/CDEII/CO2EII_AVAILABLE_GENERATORS.CSV").decode("latin1")))
            if r and r[0] == "D"]
    stations = {(r[4], r[7]) for r in gens}

    fac = json.loads(get("https://data.openelectricity.org.au/v3/geo/au_facilities.json"))["features"]
    cands = []
    for f in fac:
        p, g = f["properties"], f.get("geometry") or {}
        if not g.get("coordinates") or p.get("network") != "NEM":
            continue
        regions = {u.get("network_region") for u in p.get("duid_data") or []}
        cap = sum((u.get("capacity_registered") or 0) for u in p.get("duid_data") or [] if u.get("status") == "operating") or p.get("capacity_registered")
        cands.append((toks(p["name"]), regions, p["name"], g["coordinates"], cap))

    out, misses = {}, []
    for name, region in sorted(stations):
        t = toks(name)
        best, score = None, 0.0
        for ft, regions, fname, coords, cap in cands:
            if region not in regions or not t or not ft:
                continue
            s = len(t & ft) / len(t | ft)
            if s > score:
                best, score = (fname, coords, cap), s
        if best and score >= 0.5:
            out[f"{name}|{region}"] = {"name": best[0], "lon": round(best[1][0], 4), "lat": round(best[1][1], 4),
                                       "capacity": round(best[2]) if best[2] else None}
        else:
            misses.append(f"{name} ({region})")

    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False, sort_keys=True), encoding="utf8")
    print(f"matched {len(out)} of {len(stations)} stations; {len(misses)} without a location")
    for m in misses:
        print("  -", m)

    # WA (WEM): AEMO facility codes start with the Open Electricity station code
    wa = {}
    for f in fac:
        p, g = f["properties"], f.get("geometry") or {}
        if p.get("network") != "WEM" or not g.get("coordinates"):
            continue
        fuels = [u.get("fuel_tech") for u in p.get("duid_data") or [] if u.get("fuel_tech")]
        wa[p["station_code"]] = {"name": p["name"], "lon": round(g["coordinates"][0], 4), "lat": round(g["coordinates"][1], 4),
                                 "capacity": round(p["capacity_registered"]) if p.get("capacity_registered") else None,
                                 "fuel": max(set(fuels), key=fuels.count) if fuels else None}
    (ROOT / "reference" / "wa_facilities.json").write_text(json.dumps(wa, indent=1, ensure_ascii=False, sort_keys=True), encoding="utf8")
    print(f"WA: {len(wa)} facilities")


if __name__ == "__main__":
    main()
