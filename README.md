# Aus Air Watch

A live map of what Australia is breathing: air quality, methane plumes and bushfires, on a 3D globe.

## What it shows

| Layer | Source | Updates |
|---|---|---|
| Air quality stations (NSW) | NSW EPA air quality API | Hourly |
| Air quality estimates (rest of Australia) | Open-Meteo / Copernicus CAMS model | Hourly |
| Methane plumes | Carbon Mapper | As new plumes are published |
| Fire hotspots | Digital Earth Australia | Every few hours (72 h window) |
| Fire incidents | NSW Rural Fire Service | Live |
| Pollution fields: smoke, PM2.5, dust, NO₂, CO, methane | Open-Meteo / Copernicus CAMS, 1.5° grid | Every 3 hours |
| Active fires overlay | NASA VIIRS (GIBS) | Daily |
| **Electricity grid:** price, demand, generation mix, CO₂, intensity, interconnectors, every power station | AEMO NEMWEB (dispatch, SCADA, CDEII, rooftop PV) | Every 5 minutes |

**Grid emissions:** each unit's live output (AEMO SCADA) × its AEMO CDEII emission factor, summed by state. Intensity divides by all generation including rooftop solar. AEMO's official weekly CDEII is shown alongside as a check.

**Air Quality Index:** each reading divided by the national (NEPM) standard × 100. 100 means at the limit; the worst pollutant sets the overall score.

## Run it locally

Double-click `start.bat` (needs Python 3). It fetches fresh data, then opens http://localhost:8000.

## How the website stays live

- `.github/workflows/update.yml` runs every hour: `scripts/fetch_data.py` writes `site/data/*.json`, then the `site/` folder is published to GitHub Pages.
- `.github/workflows/nem.yml` runs every 5 minutes: `scripts/fetch_nem.py` writes `nem.json` and `nem_stations.json` to the `live` branch, which the page reads from raw.githubusercontent.com. That branch is a single commit, replaced each run.
- `scripts/build_stations.py` (run by hand now and then) refreshes `reference/station_locations.json`, the map positions of power stations.

## Files

- `scripts/fetch_data.py`: gathers and cleans all the data (Python standard library only)
- `site/index.html`, `site/style.css`, `site/app.js`: the map (MapLibre GL)
