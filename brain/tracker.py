from collections import Counter
from datetime import datetime, timedelta, timezone
import json
import math
import os
import random
import time
import gzip
import urllib.error
import urllib.request
from sgp4.api import Satrec, jday
from sgp4 import omm

# --- Settings ---
ACTIVE_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json"
ACTIVE_CACHE_FILE = "brain/active_cache.json"

# Launch Library 2 v2.3.0 — location IDs 12 & 27 = Cape Canaveral SFS & Kennedy Space Center
LAUNCHES_URL = (
    "https://ll.thespacedevs.com/2.3.0/launches/upcoming/"
    "?location__ids=12,27&hide_recent_previous=true&limit=6"
)
LAUNCHES_CACHE_FILE = "brain/launches_cache.json"

REPORT_FILE = "public/space_report.json"
CACHE_MAX_AGE_SECONDS = 2 * 3600  # Reuse saved copies for 2 hours
USER_AGENT = "space-traffic-tracker/1.0 (https://github.com/Tsoli-hub/space-traffic-tracker)"

EARTH_RADIUS_KM = 6371.0
KM_PER_SEC_TO_MPH = 2236.936
MAP_SAMPLE_MAX = 2000  # Keeps public/space_report.json lightweight (~40 KB)

BOX_KM = 100          # Size of each invisible "sugar cube" in space
BOX_KM_SQ = BOX_KM * BOX_KM
STEP_MINUTES = 10     # Jump forward 10 minutes per snapshot
STEPS = 144           # 144 jumps x 10 min = 24 hours
TEAM_DIST_KM = 15     # Always closer than 15 km? Docked/formation roommates!

# Active commercial/constellation fleets whose satellites coordinate spacing internally
CONSTELLATION_PREFIXES = (
    ("STARLINK", "Starlink"),
    ("ONEWEB", "OneWeb"),
    ("KUIPER", "Kuiper"),
    ("QIANFAN", "Qianfan"),
    ("GUOWANG", "Guowang"),
    ("IRIDIUM", "Iridium"),
    ("GLOBALSTAR", "Globalstar"),
    ("ORBCOMM", "Orbcomm"),
    ("FLOCK", "Planet Flock"),
    ("LEMUR", "Spire Lemur"),
    ("SPIRE", "Spire"),
    ("NUSAT", "Satellogic NuSat"),
    ("SWARM", "Swarm"),
    ("JILIN", "Jilin-1"),
    ("YAOGAN", "Yaogan"),
    ("BEIDOU", "BeiDou"),
    ("GALILEO", "Galileo"),
    ("GLONASS", "GLONASS"),
    ("GPS", "GPS"),
)

# Half of the neighboring cubes around us (13 directions) so each cube pair is checked once
NEIGHBOR_OFFSETS = [
    (ox, oy, oz)
    for ox in (-1, 0, 1)
    for oy in (-1, 0, 1)
    for oz in (-1, 0, 1)
    if (ox, oy, oz) > (0, 0, 0)
]


def load_json_with_cache(url, cache_path, label, max_attempts=3, timeout_seconds=90):
    """Load from our saved photocopy if fresh; otherwise fetch with gzip + polite retries."""
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)

    if os.path.exists(cache_path):
        age_seconds = time.time() - os.path.getmtime(cache_path)
        if age_seconds < CACHE_MAX_AGE_SECONDS:
            print(f"Using saved {label} photocopy ({int(age_seconds // 60)} min old): {cache_path}")
            with open(cache_path, "r", encoding="utf-8") as f:
                return json.load(f)

    headers = {
        "User-Agent": USER_AGENT,
        "Accept-Encoding": "gzip",
    }
    request = urllib.request.Request(url, headers=headers)

    last_exc = None
    for attempt in range(1, max_attempts + 1):
        print(f"Downloading fresh {label} (attempt {attempt}/{max_attempts})...")
        try:
            with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
                raw_bytes = response.read()
                if "gzip" in response.headers.get("Content-Encoding", "").lower():
                    raw_bytes = gzip.decompress(raw_bytes)
                data = json.loads(raw_bytes.decode("utf-8"))
            with open(cache_path, "w", encoding="utf-8") as f:
                json.dump(data, f)
            return data
        except urllib.error.HTTPError as exc:
            last_exc = exc
            print(f"  HTTP error {exc.code} for {label} ({exc.reason}).")
            # Do not retry rate limits or client-side/access errors
            if exc.code in (403, 429) or exc.code < 500:
                break
            if attempt < max_attempts:
                wait_seconds = 15 * attempt
                print(f"  Waiting {wait_seconds}s before retrying...")
                time.sleep(wait_seconds)
        except Exception as exc:
            last_exc = exc
            print(f"  Attempt {attempt} failed for {label} ({exc}).")
            if attempt < max_attempts:
                wait_seconds = 15 * attempt
                print(f"  Waiting {wait_seconds}s before retrying...")
                time.sleep(wait_seconds)

    print(f"  Could not refresh {label} ({last_exc}).")
    if os.path.exists(cache_path):
        print(f"  Falling back to previous saved copy: {cache_path}")
        with open(cache_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return None


def parse_florida_launches(raw_payload):
    """Pull clean, dashboard-friendly fields from Launch Library 2 v2.3.0."""
    if not raw_payload or "results" not in raw_payload:
        return []

    launches = []
    for item in raw_payload["results"]:
        status_obj = item.get("status") or {}
        rocket_cfg = ((item.get("rocket") or {}).get("configuration")) or {}
        provider_obj = item.get("launch_service_provider") or {}
        mission_obj = item.get("mission") or {}
        orbit_obj = mission_obj.get("orbit") or {}
        pad_obj = item.get("pad") or {}
        location_obj = pad_obj.get("location") or {}

        net_raw = item.get("net") or ""
        launches.append({
            "name": item.get("name") or "Unnamed Launch",
            "rocket": rocket_cfg.get("full_name") or rocket_cfg.get("name") or "Unknown Rocket",
            "provider": provider_obj.get("name") or "Unknown Provider",
            "mission": mission_obj.get("name") or "Not yet named",
            "mission_type": mission_obj.get("type") or "General",
            "orbit": orbit_obj.get("abbrev") or "TBD",
            "pad": pad_obj.get("name") or "Pad not yet assigned",
            "location": location_obj.get("name") or "Florida, USA",
            "net_utc": net_raw,
            "has_exact_time": "T" in net_raw,
            "status_abbrev": status_obj.get("abbrev") or "TBD",
            "status_name": status_obj.get("name") or "To Be Determined",
            "webcast_live": bool(item.get("webcast_live", False)),
        })
    return launches


def get_constellation(name):
    """Return a clean fleet label if the satellite belongs to a known constellation."""
    upper = (name or "").upper().strip()
    for prefix, label in CONSTELLATION_PREFIXES:
        if upper.startswith(prefix):
            return label
    return None


def get_launch_group(obj_id):
    """First 8 characters of OBJECT_ID (like '2026-234') identify satellites from the same rocket."""
    oid = (obj_id or "").strip().upper()
    if len(oid) >= 8 and oid[:4].isdigit() and oid[4] == "-":
        return oid[:8]
    return ""


def relationship_type(name_a, id_a, name_b, id_b):
    """Classify whether two satellites share a rocket launch, a fleet, or are unrelated."""
    launch_a = get_launch_group(id_a)
    launch_b = get_launch_group(id_b)
    if launch_a and launch_a == launch_b:
        return "same_launch"
    fleet_a = get_constellation(name_a)
    fleet_b = get_constellation(name_b)
    if fleet_a and fleet_a == fleet_b:
        return "same_fleet"
    return "cross_fleet"


def eci_to_lat_lon(pos, jd, fr):
    """Convert space (x, y, z) coordinates to approximate Earth lat/lon (degrees) and height (km)."""
    x, y, z = pos
    d = (jd - 2451545.0) + fr
    gmst_deg = (280.46061837 + 360.98564736629 * d) % 360.0
    gmst_rad = math.radians(gmst_deg)
    lon_deg = (math.degrees(math.atan2(y, x) - gmst_rad) + 180.0) % 360.0 - 180.0
    r_xy = math.sqrt(x * x + y * y)
    lat_deg = math.degrees(math.atan2(z, r_xy))
    alt_km = max(0.0, math.sqrt(x * x + y * y + z * z) - EARTH_RADIUS_KM)
    return lat_deg, lon_deg, alt_km


def get_state(sat, when):
    """Find one satellite's position (km) and velocity (km/s) at an exact second."""
    jd, fr = jday(
        when.year,
        when.month,
        when.day,
        when.hour,
        when.minute,
        when.second + when.microsecond / 1_000_000,
    )
    error, pos, vel = sat.sgp4(jd, fr)
    return (pos, vel) if error == 0 else (None, None)


def distance_3d(a, b):
    """Giant 3D tape measure (km for position, km/s for velocity difference)."""
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    dz = b[2] - a[2]
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def are_roommates(sat_a, sat_b, ref_time):
    """Check if two objects stay within 15 km all day (docked or flying in formation)."""
    for hours in (0, 4, 8, 12):
        check_t = ref_time + timedelta(hours=hours)
        p1, _ = get_state(sat_a, check_t)
        p2, _ = get_state(sat_b, check_t)
        if p1 is None or p2 is None:
            return False
        if distance_3d(p1, p2) > TEAM_DIST_KM:
            return False
    return True


def zoom_closest(sat_a, sat_b, rough_time, start_limit, end_limit, half_window_min=10):
    """Check every 1 second around the rough pass to get distance, speed, angle, height, and map spot."""
    window_start = max(start_limit, rough_time - timedelta(minutes=half_window_min))
    window_end = min(end_limit, rough_time + timedelta(minutes=half_window_min))

    best = None
    total_seconds = int((window_end - window_start).total_seconds())

    for sec in range(total_seconds + 1):
        t = window_start + timedelta(seconds=sec)
        p1, v1 = get_state(sat_a, t)
        p2, v2 = get_state(sat_b, t)
        if p1 is not None and p2 is not None and v1 is not None and v2 is not None:
            d = distance_3d(p1, p2)
            if best is None or d < best["distance_km"]:
                rel_v = distance_3d(v1, v2)
                mag1 = math.sqrt(v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2])
                mag2 = math.sqrt(v2[0] * v2[0] + v2[1] * v2[1] + v2[2] * v2[2])
                if mag1 > 0 and mag2 > 0:
                    cos_ang = (v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]) / (mag1 * mag2)
                    cos_ang = max(-1.0, min(1.0, cos_ang))
                    angle_deg = math.degrees(math.acos(cos_ang))
                else:
                    angle_deg = 0.0

                mid_pos = (
                    (p1[0] + p2[0]) / 2.0,
                    (p1[1] + p2[1]) / 2.0,
                    (p1[2] + p2[2]) / 2.0,
                )
                alt_km = max(
                    0.0,
                    math.sqrt(mid_pos[0] ** 2 + mid_pos[1] ** 2 + mid_pos[2] ** 2) - EARTH_RADIUS_KM,
                )

                best = {
                    "distance_km": d,
                    "time": t,
                    "rel_speed_kms": rel_v,
                    "rel_speed_mph": rel_v * KM_PER_SEC_TO_MPH,
                    "angle_deg": angle_deg,
                    "altitude_km": alt_km,
                    "mid_pos": mid_pos,
                }

    if best is not None:
        t_best = best["time"]
        jd_b, fr_b = jday(
            t_best.year,
            t_best.month,
            t_best.day,
            t_best.hour,
            t_best.minute,
            t_best.second + t_best.microsecond / 1_000_000,
        )
        lat, lon, _ = eci_to_lat_lon(best["mid_pos"], jd_b, fr_b)
        best["lat"] = lat
        best["lon"] = lon

    return best


def describe_crossing(angle_deg):
    if angle_deg < 25:
        return "Flying same way"
    if angle_deg <= 120:
        return "Crossing paths"
    return "Nearly head-on"


def classify_pass(dist_km, rel_speed_kms):
    """Combine distance AND crossing speed so slow passes aren't over-dramatized."""
    if dist_km < 5 and rel_speed_kms >= 10:
        return "FAST_CLOSE", "Fast close pass"
    if dist_km < 5:
        return "CLOSE_SLOW", "Slower close pass"
    if dist_km < 25:
        return "WATCH", "Keep an eye on it"
    return "CLEAR", "Plenty of room"


def bucket_altitude(alt_km):
    if alt_km < 450:
        return "Under 450 km (very low)"
    if alt_km < 650:
        return "450–650 km (main lane)"
    if alt_km < 1000:
        return "650–1,000 km"
    if alt_km < 2000:
        return "1,000–2,000 km"
    if alt_km < 35000:
        return "2,000–35,000 km (middle)"
    return "35,000+ km (high orbit)"


ORBIT_BUCKET_ORDER = [
    "Under 450 km (very low)",
    "450–650 km (main lane)",
    "650–1,000 km",
    "1,000–2,000 km",
    "2,000–35,000 km (middle)",
    "35,000+ km (high orbit)",
]


def main():
    # 1. Load satellites
    raw_satellites = load_json_with_cache(ACTIVE_URL, ACTIVE_CACHE_FILE, "active satellites")
    if not raw_satellites:
        raise RuntimeError("No satellite data available to scan.")

    sats = []
    fleet_counter = Counter()
    for item in raw_satellites:
        try:
            sat = Satrec()
            omm.initialize(sat, item)
            name = item.get("OBJECT_NAME") or "Unnamed Object"
            obj_id = item.get("OBJECT_ID") or ""
            sats.append((name, obj_id, sat))
            fleet_name = get_constellation(name)
            fleet_counter[fleet_name if fleet_name else "Other / Single"] += 1
        except Exception:
            continue

    print(f"Ready to track {len(sats):,} active satellites across the next 24 hours!\n")

    start_time = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    end_time = start_time + timedelta(minutes=STEPS * STEP_MINUTES)

    pair_stats = {}
    orbit_counter = Counter()
    snapshot_dots = []
    total_brute_checks = 0
    shortcut_checks = 0
    scan_start = time.time()

    # 2. Coarse 24-hour scan with invisible 100 km grid boxes
    for step in range(STEPS + 1):
        check_time = start_time + timedelta(minutes=step * STEP_MINUTES)
        jd, fr = jday(
            check_time.year,
            check_time.month,
            check_time.day,
            check_time.hour,
            check_time.minute,
            check_time.second,
        )

        grid = {}
        valid_count = 0
        for idx, (name, _, sat) in enumerate(sats):
            error, pos, _ = sat.sgp4(jd, fr)
            if error != 0:
                continue
            x, y, z = pos
            if step == 0:
                lat, lon, alt_km = eci_to_lat_lon(pos, jd, fr)
                orbit_counter[bucket_altitude(alt_km)] += 1
                is_big_fleet = 1 if get_constellation(name) else 0
                snapshot_dots.append([round(lat, 1), round(lon, 1), int(round(alt_km)), is_big_fleet])
            cell = (int(x // BOX_KM), int(y // BOX_KM), int(z // BOX_KM))
            grid.setdefault(cell, []).append((idx, x, y, z))
            valid_count += 1

        total_brute_checks += valid_count * (valid_count - 1) // 2

        for (cx, cy, cz), members in grid.items():
            # Pairs inside the same grid box
            count_in_cell = len(members)
            for i in range(count_in_cell):
                idx_a, x1, y1, z1 = members[i]
                for j in range(i + 1, count_in_cell):
                    idx_b, x2, y2, z2 = members[j]
                    shortcut_checks += 1
                    dx = x2 - x1
                    dy = y2 - y1
                    dz = z2 - z1
                    d_sq = dx * dx + dy * dy + dz * dz
                    if d_sq <= BOX_KM_SQ:
                        key = (idx_a, idx_b) if idx_a < idx_b else (idx_b, idx_a)
                        if key not in pair_stats or d_sq < pair_stats[key]["min_sq"]:
                            pair_stats[key] = {
                                "idx_a": key[0],
                                "idx_b": key[1],
                                "min_sq": d_sq,
                                "min_time": check_time,
                            }

            # Pairs across touching neighbor boxes
            for ox, oy, oz in NEIGHBOR_OFFSETS:
                neighbor = grid.get((cx + ox, cy + oy, cz + oz))
                if not neighbor:
                    continue
                for idx_a, x1, y1, z1 in members:
                    for idx_b, x2, y2, z2 in neighbor:
                        shortcut_checks += 1
                        dx = x2 - x1
                        dy = y2 - y1
                        dz = z2 - z1
                        d_sq = dx * dx + dy * dy + dz * dz
                        if d_sq <= BOX_KM_SQ:
                            key = (idx_a, idx_b) if idx_a < idx_b else (idx_b, idx_a)
                            if key not in pair_stats or d_sq < pair_stats[key]["min_sq"]:
                                pair_stats[key] = {
                                    "idx_a": key[0],
                                    "idx_b": key[1],
                                    "min_sq": d_sq,
                                    "min_time": check_time,
                                }

        if step > 0 and step % 24 == 0:
            hours_done = (step * STEP_MINUTES) // 60
            print(f"  Scanned {hours_done}/24 hours...")

    elapsed = time.time() - scan_start
    saved_pct = (1 - shortcut_checks / total_brute_checks) * 100 if total_brute_checks else 0

    # Sample up to 2,000 dots evenly across the catalog for the live scatter maps
    rng = random.Random(42)
    map_dots = rng.sample(snapshot_dots, MAP_SAMPLE_MAX) if len(snapshot_dots) > MAP_SAMPLE_MAX else snapshot_dots

    # 3. Summarize all within-100-km pairs by relationship
    rel_counts = {"same_fleet": 0, "same_launch": 0, "cross_fleet": 0}
    cross_candidates = []
    for pair in pair_stats.values():
        name_a, id_a, _ = sats[pair["idx_a"]]
        name_b, id_b, _ = sats[pair["idx_b"]]
        rel = relationship_type(name_a, id_a, name_b, id_b)
        rel_counts[rel] += 1
        if rel == "cross_fleet":
            cross_candidates.append(pair)

    cross_candidates.sort(key=lambda x: x["min_sq"])

    # 4. 1-second close-up zoom on the closest different-fleet non-roommate pairs
    zoomed = []
    roommates_skipped = 0

    for pair in cross_candidates:
        if len(zoomed) >= 40:
            break
        name_a, _, sat_a = sats[pair["idx_a"]]
        name_b, _, sat_b = sats[pair["idx_b"]]
        if are_roommates(sat_a, sat_b, start_time):
            roommates_skipped += 1
            continue
        fine = zoom_closest(sat_a, sat_b, pair["min_time"], start_time, end_time)
        if fine is None:
            continue
        zoomed.append({
            "idx_a": pair["idx_a"],
            "idx_b": pair["idx_b"],
            "sat_a": name_a,
            "sat_b": name_b,
            "rough_km": math.sqrt(pair["min_sq"]),
            **fine,
        })

    zoomed.sort(key=lambda x: x["distance_km"])

    def same_team(idx_1, idx_2):
        return idx_1 == idx_2 or are_roommates(sats[idx_1][2], sats[idx_2][2], start_time)

    picked_items = []
    top_unique = []
    for item in zoomed:
        duplicate = False
        for picked in picked_items:
            same_way = same_team(item["idx_a"], picked["idx_a"]) and same_team(item["idx_b"], picked["idx_b"])
            flip_way = same_team(item["idx_a"], picked["idx_b"]) and same_team(item["idx_b"], picked["idx_a"])
            if same_way or flip_way:
                duplicate = True
                break
        if not duplicate:
            picked_items.append(item)
            level, label = classify_pass(item["distance_km"], item["rel_speed_kms"])
            top_unique.append({
                "sat_a": item["sat_a"],
                "sat_b": item["sat_b"],
                "rough_km": round(item["rough_km"], 1),
                "distance_km": round(item["distance_km"], 1),
                "within_data_blur": item["distance_km"] <= 1.5,
                "rel_speed_kms": round(item["rel_speed_kms"], 1),
                "rel_speed_mph": int(round(item["rel_speed_mph"], -2)),
                "angle_deg": round(item["angle_deg"]),
                "crossing_type": describe_crossing(item["angle_deg"]),
                "altitude_km": int(round(item["altitude_km"])),
                "lat": round(item["lat"], 1),
                "lon": round(item["lon"], 1),
                "time_utc": item["time"].strftime("%Y-%m-%dT%H:%M:%SZ"),
                "risk_level": level,
                "risk_label": label,
            })
        if len(top_unique) >= 10:
            break

    # Build simple chart summaries
    orbit_bands = [
        {"label": label, "count": orbit_counter.get(label, 0)}
        for label in ORBIT_BUCKET_ORDER
    ]

    named_fleets = [
        (name, count)
        for name, count in fleet_counter.most_common()
        if name != "Other / Single"
    ][:5]
    top_fleets = [{"label": name, "count": count} for name, count in named_fleets]
    top_five_total = sum(count for _, count in named_fleets)
    other_total = len(sats) - top_five_total
    if other_total > 0:
        top_fleets.append({"label": "All other satellites", "count": other_total})

    # 5. Grab upcoming Florida rocket launches
    print()
    raw_launches = load_json_with_cache(LAUNCHES_URL, LAUNCHES_CACHE_FILE, "Florida launches")
    florida_launches = parse_florida_launches(raw_launches)

    # 6. Write handoff file for Next.js
    os.makedirs(os.path.dirname(REPORT_FILE), exist_ok=True)
    report = {
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "window_hours": (STEPS * STEP_MINUTES) // 60,
        "satellites_tracked": len(sats),
        "elapsed_seconds": round(elapsed, 2),
        "brute_force_checks": total_brute_checks,
        "sugar_cube_checks": shortcut_checks,
        "checks_skipped_pct": round(saved_pct, 3),
        "roommates_skipped": roommates_skipped,
        "pair_breakdown": rel_counts,
        "orbit_bands": orbit_bands,
        "top_fleets": top_fleets,
        "map_sample_size": len(map_dots),
        "map_dots": map_dots,
        "closest_passes": top_unique,
        "florida_launches": florida_launches,
    }
    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    # 7. Quick summary in Terminal
    print(f"\nDone in {elapsed:.1f}s! Skipped {saved_pct:.3f}% of pair checks.")
    print(f"Saved {len(map_dots):,} sampled map dots + pass coordinates to {REPORT_FILE}")
    print(
        f"Pairs within 100 km today -> Same fleet: {rel_counts['same_fleet']:,} | "
        f"Same rocket: {rel_counts['same_launch']:,} | "
        f"Different fleets: {rel_counts['cross_fleet']:,}\n"
    )

    print("Top 5 Different-Fleet Close Passes:")
    for rank, info in enumerate(top_unique[:5], start=1):
        pretty_time = info["time_utc"].replace("T", " ").replace("Z", " UTC")
        print(
            f"  {rank}. {info['sat_a']} & {info['sat_b']} -> "
            f"{info['distance_km']:.1f} km | {info['rel_speed_mph']:,} mph ({info['crossing_type']}) | "
            f"Lat {info['lat']}, Lon {info['lon']} | {pretty_time} [{info['risk_label']}]"
        )


if __name__ == "__main__":
    main()
    