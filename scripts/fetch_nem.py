"""Live National Electricity Market snapshot from AEMO NEMWEB, every 5 minutes.

Combines:
  DispatchIS        regional spot price, demand, net interchange, interconnector flows
  Dispatch_SCADA    live output of every generating unit (MW)
  CDEII             AEMO's emission factor (t CO2-e/MWh) and fuel for every unit
  Rooftop PV        estimated rooftop solar output per region (30-minute)
  CDEII summary     AEMO's official weekly emissions intensity index

Writes nem.json (current state + rolling 24 h history) and nem_stations.json (per-station live output).
Usage: python fetch_nem.py [--prev path/to/previous/nem.json] [--out dir]
Standard library only.
"""

import argparse
import csv
import io
import json
import re
import sys
import urllib.request
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NEMWEB = "https://nemweb.com.au/Reports/Current/"
UA = {"User-Agent": "aus-air-watch/1.0 (open data dashboard)"}
AEST = timezone(timedelta(hours=10))  # NEM time, no daylight saving
REGIONS = ["QLD1", "NSW1", "VIC1", "SA1", "TAS1"]
HISTORY_HOURS = 24

FUEL_GROUP = {
    "Black coal": "coal_black", "Brown coal": "coal_brown",
    "Natural Gas (Pipeline)": "gas", "Coal seam methane": "gas", "Coal Seam Methane": "gas",
    "Coal mine waste gas": "gas", "Ethane": "gas",
    "Diesel oil": "liquid", "Kerosene - non aviation": "liquid",
    "Hydro": "hydro", "Wind": "wind", "Solar": "solar", "Battery Storage": "battery",
    "Landfill biogas methane": "bio", "Biomass and industrial materials": "bio", "Bagasse": "bio", "Other Biofuels": "bio",
}
RENEWABLE = {"hydro", "wind", "solar", "rooftop", "bio"}

# Positive MWFLOW runs from the first region to the second
INTERCONNECTORS = {
    "NSW1-QLD1": ("NSW1", "QLD1", "QNI"),
    "N-Q-MNSP1": ("NSW1", "QLD1", "Terranora"),
    "VIC1-NSW1": ("VIC1", "NSW1", "VIC–NSW"),
    "V-SA": ("VIC1", "SA1", "Heywood"),
    "V-S-MNSP1": ("VIC1", "SA1", "Murraylink"),
    "T-V-MNSP1": ("TAS1", "VIC1", "Basslink"),
}


def get(url, timeout=60):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()


def latest_zip(folder):
    html = get(NEMWEB + folder + "/").decode("latin1")
    links = re.findall(r'HREF="([^"]+\.zip)"', html, re.I)
    if not links:
        raise RuntimeError(f"no files in {folder}")
    return "https://nemweb.com.au" + sorted(links)[-1]


def tables(raw_csv):
    """Parse an AEMO multi-table CSV into {TABLE: [dict rows]}."""
    out, header, key = defaultdict(list), None, None
    for r in csv.reader(io.StringIO(raw_csv)):
        if not r:
            continue
        if r[0] == "I":
            key, header = r[2], r[4:]
        elif r[0] == "D" and header and r[2] == key:
            out[key].append(dict(zip(header, r[4:])))
    return out


def zip_tables(url):
    z = zipfile.ZipFile(io.BytesIO(get(url)))
    return tables(z.read(z.namelist()[0]).decode("latin1"))


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def parse_time(s):
    return datetime.strptime(s, "%Y/%m/%d %H:%M:%S").replace(tzinfo=AEST)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prev", help="previous nem.json, for history")
    ap.add_argument("--out", default=str(ROOT / "site" / "data"))
    args = ap.parse_args()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    # --- dispatch: price, demand, flows ---
    d = zip_tables(latest_zip("DispatchIS_Reports"))
    price_rows = [r for r in d["PRICE"] if r.get("INTERVENTION") == "0"] or d["PRICE"]
    interval = parse_time(price_rows[0]["SETTLEMENTDATE"])
    regions = {r: {"id": r} for r in REGIONS}
    for r in price_rows:
        if r["REGIONID"] in regions:
            regions[r["REGIONID"]]["price"] = round(num(r["RRP"]), 2)
    for r in d["REGIONSUM"]:
        if r["REGIONID"] in regions and r.get("INTERVENTION") == "0":
            regions[r["REGIONID"]].update({
                "demand": round(num(r["TOTALDEMAND"])),
                "net_interchange": round(num(r["NETINTERCHANGE"])),  # positive = exporting
                "available": round(num(r["AVAILABLEGENERATION"]) or 0),
            })
    flows = []
    for r in d["INTERCONNECTORRES"]:
        ic = INTERCONNECTORS.get(r["INTERCONNECTORID"])
        if not ic or r.get("INTERVENTION") != "0":
            continue
        mw = num(r["MWFLOW"]) or 0
        exp, imp = num(r["EXPORTLIMIT"]), num(r["IMPORTLIMIT"])
        limit = exp if mw >= 0 else (abs(imp) if imp is not None else None)
        flows.append({
            "id": r["INTERCONNECTORID"], "name": ic[2],
            "from": ic[0] if mw >= 0 else ic[1], "to": ic[1] if mw >= 0 else ic[0],
            "mw": round(abs(mw)), "limit": None if limit is None else round(limit),
            "losses": round(num(r["MWLOSSES"]) or 0, 1),
        })

    # --- emission factors and fuels per unit ---
    gens = tables(get(NEMWEB + "CDEII/CO2EII_AVAILABLE_GENERATORS.CSV").decode("latin1"))["PUBLISHING"]
    units = {}
    for g in gens:
        u = units.setdefault(g["DUID"], {"station": g["STATIONNAME"], "region": g["REGIONID"],
                                         "fuel": FUEL_GROUP.get(g["CO2E_ENERGY_SOURCE"], "other"), "factors": []})
        f = num(g["CO2E_EMISSIONS_FACTOR"])
        if f is not None:
            u["factors"].append(f)
    for u in units.values():
        u["factor"] = sum(u["factors"]) / len(u["factors"]) if u["factors"] else 0.0

    # --- live unit output ---
    scada_rows = zip_tables(latest_zip("Dispatch_SCADA"))["UNIT_SCADA"]
    scada_time = parse_time(scada_rows[0]["SETTLEMENTDATE"]) if scada_rows else interval

    mix = {r: defaultdict(float) for r in REGIONS}
    emissions = defaultdict(float)  # t/h
    stations = {}
    unknown_mw = 0.0
    for r in scada_rows:
        mw = num(r["SCADAVALUE"]) or 0.0
        u = units.get(r["DUID"])
        if not u or u["region"] not in mix:
            unknown_mw += max(mw, 0)
            continue
        fuel = u["fuel"]
        if fuel == "battery" and mw < 0:
            mix[u["region"]]["battery_charging"] += mw
        elif fuel == "hydro" and mw < 0:
            mix[u["region"]]["pumping"] += mw
        else:
            mix[u["region"]][fuel] += max(mw, 0)
        e = max(mw, 0) * u["factor"]
        emissions[u["region"]] += e
        key = f'{u["station"]}|{u["region"]}'
        s = stations.setdefault(key, {"station": u["station"], "region": u["region"], "fuel": fuel, "mw": 0.0, "co2": 0.0, "fuel_mw": defaultdict(float)})
        s["mw"] += mw
        s["co2"] += e
        s["fuel_mw"][fuel] += abs(mw)

    # --- rooftop solar (30 min, latest estimate) ---
    rooftop_time = None
    try:
        rt = zip_tables(latest_zip("ROOFTOP_PV/ACTUAL"))["ACTUAL"]
        for r in rt:
            if r["REGIONID"] in mix:
                mix[r["REGIONID"]]["rooftop"] = num(r["POWER"]) or 0.0
                rooftop_time = r["INTERVAL_DATETIME"]
    except Exception as e:
        print("rooftop failed:", e, file=sys.stderr)

    # --- official weekly CDEII intensity ---
    cdeii = {}
    try:
        summ = tables(get(NEMWEB + "CDEII/CO2EII_SUMMARY_RESULTS.CSV").decode("latin1"))["PUBLISHING"]
        last = max(r["SETTLEMENTDATE"] for r in summ)
        for r in summ:
            if r["SETTLEMENTDATE"] == last:
                cdeii[r["REGIONID"]] = num(r["CO2E_INTENSITY_INDEX"])
        cdeii_week = last[:10].replace("/", "-")
    except Exception as e:
        cdeii_week = None
        print("CDEII summary failed:", e, file=sys.stderr)

    # --- per-region results ---
    def summarise(m, co2):
        supply = sum(v for k, v in m.items() if k not in ("battery_charging", "pumping"))
        renew = sum(v for k, v in m.items() if k in RENEWABLE)
        return {
            "generation": round(supply),
            "mix": {k: round(v) for k, v in sorted(m.items()) if abs(v) >= 0.5},
            "co2_t_per_h": round(co2),
            "intensity": round(co2 / supply * 1000) if supply > 0 else None,  # kg CO2-e per MWh
            "renewable_pct": round(renew / supply * 100, 1) if supply > 0 else None,
        }

    nem_mix = defaultdict(float)
    for r in REGIONS:
        regions[r].update(summarise(mix[r], emissions[r]))
        regions[r]["cdeii_official"] = None if cdeii.get(r) is None else round(cdeii[r] * 1000)
        for k, v in mix[r].items():
            nem_mix[k] += v
    nem = summarise(nem_mix, sum(emissions.values()))
    total_demand = sum(regions[r].get("demand") or 0 for r in REGIONS)
    nem["demand"] = total_demand
    nem["price"] = round(sum((regions[r].get("price") or 0) * (regions[r].get("demand") or 0) for r in REGIONS) / total_demand, 2) if total_demand else None
    nem["cdeii_official"] = None if cdeii.get("NEM") is None else round(cdeii["NEM"] * 1000)

    # --- history (rolling 24 h) ---
    history = []
    if args.prev:
        try:
            history = json.loads(Path(args.prev).read_text(encoding="utf8")).get("history", [])
        except Exception as e:
            print("no previous history:", e, file=sys.stderr)
    stamp = interval.isoformat()
    point = {"t": stamp, "nem": [nem["price"], nem["intensity"], nem["renewable_pct"], nem["co2_t_per_h"], nem["demand"]]}
    for r in REGIONS:
        g = regions[r]
        point[r] = [g.get("price"), g.get("intensity"), g.get("renewable_pct"), g.get("co2_t_per_h"), g.get("demand")]
    history = [h for h in history if h.get("t") != stamp] + [point]
    cutoff = (interval - timedelta(hours=HISTORY_HOURS)).isoformat()
    history = sorted((h for h in history if h["t"] > cutoff), key=lambda h: h["t"])

    # --- stations with locations ---
    locs = json.loads((ROOT / "reference" / "station_locations.json").read_text(encoding="utf8"))
    st_out = []
    for key, s in stations.items():
        loc = locs.get(key)
        main_fuel = max(s["fuel_mw"], key=s["fuel_mw"].get) if s["fuel_mw"] else s["fuel"]
        st_out.append({
            "name": (loc or {}).get("name") or s["station"].title(),
            "region": s["region"], "fuel": main_fuel,
            "mw": round(s["mw"], 1), "co2": round(s["co2"], 1),
            "capacity": (loc or {}).get("capacity"),
            "lat": (loc or {}).get("lat"), "lon": (loc or {}).get("lon"),
        })
    st_out.sort(key=lambda s: -abs(s["mw"]))

    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    result = {
        "generated": now, "interval": stamp, "scada_interval": scada_time.isoformat(),
        "rooftop_interval": rooftop_time, "cdeii_week": cdeii_week,
        "nem": nem, "regions": regions, "interconnectors": flows, "history": history,
        "unmatched_mw": round(unknown_mw),
    }
    (out_dir / "nem.json").write_text(json.dumps(result, separators=(",", ":")), encoding="utf8")
    (out_dir / "nem_stations.json").write_text(json.dumps({"generated": now, "interval": stamp, "stations": st_out},
                                                          ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    print(f"{stamp}: NEM {nem['generation']} MW, {nem['co2_t_per_h']} t/h, {nem['intensity']} kg/MWh, "
          f"{nem['renewable_pct']}% renewable, ${nem['price']}/MWh; history {len(history)} points")


if __name__ == "__main__":
    main()
