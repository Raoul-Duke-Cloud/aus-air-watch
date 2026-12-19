@echo off
rem Fetch fresh data, then open the site at http://localhost:8000
cd /d "%~dp0"
echo Fetching live data (the NSW feed can take a few minutes)...
python scripts\fetch_data.py
echo.
echo Opening http://localhost:8000  (press Ctrl+C to stop)
start "" http://localhost:8000
python -m http.server 8000 --directory site
