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
| Smoke, NO₂, methane, active fires (overlays) | NASA GIBS | Daily |

**Air Quality Index:** each reading divided by the national (NEPM) standard × 100. 100 means at the limit; the worst pollutant sets the overall score.

## Run it locally

Double-click `start.bat` (needs Python 3). It fetches fresh data, then opens http://localhost:8000.

## How the website stays live

`.github/workflows/update.yml` runs every hour on GitHub Actions. It runs `scripts/fetch_data.py`, which writes `site/data/*.json`, then publishes the `site/` folder to GitHub Pages.

## Files

- `scripts/fetch_data.py`: gathers and cleans all the data (Python standard library only)
- `site/index.html`, `site/style.css`, `site/app.js`: the map (MapLibre GL)
