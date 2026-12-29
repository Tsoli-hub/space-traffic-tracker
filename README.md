
# Space Traffic Tracker
# Vibe coded by Mariah Tsolirides using Gemini AI
# README Last Updated on December 29, 2026
**Live Dashboard:** [space-traffic-tracker.vercel.app](https://space-traffic-tracker.vercel.app/)

Automated 24-hour orbital close-approach screening and Florida rocket launch monitor built with Python (`sgp4`), GitHub Actions, and Next.js 16.

Built by **Mariah Tsolirides** — [LinkedIn](https://www.linkedin.com/in/mariah-tsolirides-791b6175/) · [GitHub](https://github.com/Tsoli-hub)

## What It Does

Every 6 hours, a GitHub Actions workflow runs a Python orbital-mechanics pipeline (`brain/tracker.py`) that propagates active satellites from CelesTrak's public catalog over the next 24 hours, separates coordinated constellation and same-launch neighbors from unrelated cross-fleet passes, pulls upcoming Cape Canaveral and Kennedy Space Center launches from Launch Library 2 (`v2.3.0`), and writes a single JSON snapshot (`public/space_report.json`) served by a Next.js App Router dashboard.

## Performance Snapshot

Numbers from the December 29, 2026 scan run:

- **17,019** active satellites propagated across 24 hours (145 snapshots at 10-minute intervals)
- **99.988%** of naive pair comparisons (~21 billion) skipped via 100 km 3D spatial grid hashing
- **5.3 seconds** total scan runtime on standard hardware
- **Noise separated within 100 km:** 286,765 same-fleet pairs and 2,505 same-rocket launch pairs filtered out to isolate 130,255 cross-fleet encounters
- **Example high-energy encounter:** `STARLINK-30793` & `BALKAN-1` crossing nearly head-on at **31,900 mph** (2.3 km separation, 488 km altitude)

## Engineering Design Decisions

- **100 km Spatial Voxel Grid:** Hashes each satellite's `(x, y, z)` ECI coordinates into 100 km cells and compares only objects within the same cell plus 13 half-space neighbor offsets, avoiding redundant pair checks while catching encounters within 100 km at each snapshot.
- **Two-Stage Coarse-to-Fine Propagation:** Uses a 10-minute coarse grid scan to shortlist candidates, then zooms to 1-second SGP4 propagation around the closest snapshot to calculate minimum separation, relative crossing speed, crossing angle, and altitude.
- **Operational Deduplication:** Groups docked/formation-flying spacecraft (staying within 15 km across 12 hours), separates known mega-constellations, and identifies co-launched objects by their `OBJECT_ID` launch prefix so one space station or fleet does not dominate the dashboard.
- **API Hygiene & Resilience:** Uses local 2-hour response caching, an identifiable `User-Agent`, and fallback to the previous cached payload to respect CelesTrak refresh cycles and Launch Library 2 rate limits (15 req/hr unauthenticated).
- **Zero-Database Automation:** Commits fresh `public/space_report.json` snapshots via `.github/workflows/update-report.yml` every 6 hours, keeping the Next.js front end fast, static-friendly, and free to host.

## Tech Stack

- **Data & Orbital Math:** Python, `sgp4`, CelesTrak GP/OMM API, Launch Library 2 (`v2.3.0`, locations `12,27`)
- **Automation:** GitHub Actions (scheduled cron + manual dispatch)
- **Web Dashboard:** Next.js 16 (App Router, TypeScript), Tailwind CSS, Vercel (`Space Grotesk` + `JetBrains Mono`)

## Run Locally

```bash
# 1. Clone and enter the repo
git clone [https://github.com/Tsoli-hub/space-traffic-tracker.git](https://github.com/Tsoli-hub/space-traffic-tracker.git)
cd space-traffic-tracker

# 2. Run the Python tracker (generates public/space_report.json)
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python brain/tracker.py

# 3. Start the Next.js dashboard
npm install
npm run dev
```

## Limitations & Disclaimer

Public CelesTrak GP/OMM orbital elements typically carry roughly ~1 km positional uncertainty, so sub-kilometer close-approach readings generally fall inside that margin rather than confirming an actual collision. Real conjunction assessment relies on higher-precision ephemerides, covariance data, and dedicated tracking networks. This repository is strictly an educational portfolio project and is not intended for flight-safety or collision-avoidance decisions.