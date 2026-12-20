# Aus Air Watch

A live map of what Australia is breathing: air quality, methane plumes and bushfires, on a 3D globe.

## What it shows

| Layer | Source | Updates |
|---|---|---|
| Air quality stations: NSW, QLD, ACT, TAS | NSW EPA API, Queensland Government XML feed, ACT Health (data.act.gov.au), EPA Tasmania BLANkET | Hourly (TAS every 10 min) |
| Air quality estimates where there's no station | Open-Meteo / Copernicus CAMS model | Hourly |
| Methane plumes | Carbon Mapper | As new plumes are published |
| Fire hotspots | Digital Earth Australia | Every few hours (72 h window) |
| Fire incidents | NSW Rural Fire Service | Live |
| Pollution fields: smoke, PM2.5, dust, NO₂, CO, methane | Open-Meteo / Copernicus CAMS, 1.5° grid | Every 3 hours |
| Active fires overlay | NASA VIIRS (GIBS) | Daily |
| **Electricity grid:** price, demand, generation mix, CO₂, intensity, interconnectors, every power station | AEMO NEMWEB (dispatch, SCADA, CDEII, rooftop PV) | Every 5 minutes |
| Price forecasts and FCAS (grid backup) prices | AEMO P5MIN, Predispatch, dispatch prices | Every 5 minutes |
| Western Australia's grid (WEM) | AEMO WA reference dispatch solution | Every 5 minutes |
| Aircraft in the air + estimated aviation CO₂ | OpenSky Network (anonymous) | Every 20 minutes |
| Road transport CO₂ (modelled) | National Greenhouse Gas Inventory total × typical traffic pattern | Computed live |

**Grid emissions:** each unit's live output (AEMO SCADA) × its AEMO CDEII emission factor, summed by state. Intensity divides by all generation including rooftop solar. AEMO's official weekly CDEII is shown alongside as a check.

**WA grid:** AEMO WA dispatch per facility × typical emission factors by fuel (coal 1.0, CCGT 0.40, OCGT 0.60, distillate 0.80 t/MWh). Excludes rooftop solar.

**Transport (estimates):** aviation = airborne aircraft × typical fuel burn for their speed class × 3.16 t CO₂ per t fuel. Road = 86 Mt/yr (≈85% of transport's 100.8 Mt, year to Dec 2025) spread over a weekday/weekend traffic profile. Not measured.

**Map:** OpenFreeMap vector tiles (no key), Photon (OpenStreetMap) place search, NASA Black Marble as an optional night-lights layer.

**Air Quality Index:** each reading divided by the national (NEPM) standard × 100. 100 means at the limit; the worst pollutant sets the overall score.

## Run it locally

Double-click `start.bat` (needs Python 3). It fetches fresh data, then opens http://localhost:8000.

## How the website stays live

- `.github/workflows/live.yml` keeps one job running at all times. GitHub runs frequent schedules late, so each run loops for about 5.5 hours. It runs `scripts/fetch_nem.py` every 5 minutes and `scripts/fetch_data.py` every hour, then force-pushes all the JSON to the `live` branch. That branch is a single commit, so the repo doesn't grow. A new run is queued every 30 minutes, so the next one starts as soon as the last finishes.
- The page reads its data from that branch via raw.githubusercontent.com. Run locally, it reads `site/data/`.
- `.github/workflows/update.yml` publishes the `site/` folder to GitHub Pages when the code changes.
- `scripts/build_stations.py` (run by hand now and then) refreshes `reference/station_locations.json` and `reference/wa_facilities.json`, the map positions of power stations.

## Files

- `scripts/fetch_data.py`: gathers and cleans all the data (Python standard library only)
- `site/index.html`, `site/style.css`, `site/app.js`: the map (MapLibre GL)
