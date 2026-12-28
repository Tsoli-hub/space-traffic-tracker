from datetime import datetime, timedelta, timezone
import json
import math
import os
import time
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

BOX_KM = 100          # Size of each invisible "sugar cube" in space
BOX_KM_SQ = BOX_KM * BOX_KM
STEP_MINUTES = 10     # Jump forward 10 minutes per snapshot
STEPS = 144           # 144 jumps x 10 min = 24 hours
TEAM_DIST_KM = 15     # Always closer than 15 km? Docked/formation roommates!

# Half of the neighboring cubes around us (13 directions) so each cube pair is checked once
NEIGHBOR_OFFSETS = [
    (ox, oy, oz)
    for ox in (-1, 0, 1)
    for oy in (-1, 0, 1)
    for oz in (-1, 0, 1)
    if (ox, oy, oz) > (0, 0, 0)
]


def load_json_with_cache(url, cache_path, label):
    """Load from our saved photocopy if fresh; otherwise fetch from the free API."""
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)

    if os.path.exists(cache_path):
        age_seconds = time.time() - os.path.getmtime(cache_path)
        if age_seconds < CACHE_MAX_AGE_SECONDS:
            print(f"Using saved {label} photocopy ({int(age_seconds // 60)} min old): {cache_path}")
            with open(cache_path, "r", encoding="utf-8") as f:
                return json.load(f)

    print(f"Downloading fresh {label}...")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = json.loads(response.read().decode("utf-8"))
        with open(cache_path, "w", encoding="utf-8") as f:
            json.dump(data, f)
        return data
    except Exception as exc:
        print(f"  Could not refresh {label} ({exc}).")
        if os.path.exists(cache_path):
            print(f"  Falling back to previous saved copy: {cache_path}")
            with open(cache_path, "r", encoding="utf-8") as f:
                return json.load(f)
        return None


def parse_florida_launches(raw_payload):
    """Pull just the clean, dashboard-friendly fields from Launch Library 2 v2.3.0."""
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
            "mission": mission_obj.get("name") or "TBD",
            "mission_type": mission_obj.get("type") or "TBD",
            "orbit": orbit_obj.get("abbrev") or "TBD",
            "pad": pad_obj.get("name") or "Unknown Pad",
            "location": location_obj.get("name") or "Florida, USA",
            "net_utc": net_raw,
            "has_exact_time": "T" in net_raw,
            "status_abbrev": status_obj.get("abbrev") or "TBD",
            "status_name": status_obj.get("name") or "To Be Determined",
            "webcast_live": bool(item.get("webcast_live", False)),
        })
    return launches


def get_position(sat, when):
    """Find one satellite's (x, y, z) spot in km at any exact second."""
    jd, fr = jday(
        when.year,
        when.month,
        when.day,
        when.hour,
        when.minute,
        when.second + when.microsecond / 1_000_000,
    )
    error, pos, _ = sat.sgp4(jd, fr)
    return pos if error == 0 else None


def distance_km(p1, p2):
    """Our giant 3D tape measure (in kilometers)."""
    dx = p2[0] - p1[0]
    dy = p2[1] - p1[1]
    dz = p2[2] - p1[2]
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def are_roommates(sat_a, sat_b, ref_time):
    """Check if two objects stay within 15 km all day (docked or flying in formation)."""
    for hours in (0, 4, 8, 12):
        check_t = ref_time + timedelta(hours=hours)
        p1 = get_position(sat_a, check_t)
        p2 = get_position(sat_b, check_t)
        if p1 is None or p2 is None:
            return False
        if distance_km(p1, p2) > TEAM_DIST_KM:
            return False
    return True


def zoom_closest(sat_a, sat_b, rough_time, start_limit, end_limit, half_window_min=10):
    """Photo-finish zoom: check every 1 second around the rough closest pass."""
    window_start = max(start_limit, rough_time - timedelta(minutes=half_window_min))
    window_end = min(end_limit, rough_time + timedelta(minutes=half_window_min))

    best_dist = None
    best_time = rough_time
    total_seconds = int((window_end - window_start).total_seconds())

    for sec in range(total_seconds + 1):
        t = window_start + timedelta(seconds=sec)
        p1 = get_position(sat_a, t)
        p2 = get_position(sat_b, t)
        if p1 is not None and p2 is not None:
            d = distance_km(p1, p2)
            if best_dist is None or d < best_dist:
                best_dist = d
                best_time = t
    return best_dist, best_time


def classify_pass(dist_km):
    if dist_km < 5:
        return "RED", "Very close neighbors"
    if dist_km < 25:
        return "YELLOW", "Keep an eye on it"
    return "GREEN", "Plenty of elbow room"


def main():
    # 1. Load satellites
    raw_satellites = load_json_with_cache(ACTIVE_URL, ACTIVE_CACHE_FILE, "active satellites")
    if not raw_satellites:
        raise RuntimeError("No satellite data available to scan.")

    sats = []
    for item in raw_satellites:
        try:
            sat = Satrec()
            omm.initialize(sat, item)
            sats.append((item["OBJECT_NAME"], sat))
        except Exception:
            continue

    print(f"Ready to track {len(sats):,} active satellites across the next 24 hours!\n")

    start_time = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    end_time = start_time + timedelta(minutes=STEPS * STEP_MINUTES)

    pair_stats = {}
    total_brute_checks = 0
    shortcut_checks = 0
    scan_start = time.time()

    # 2. Coarse 24-hour scan with invisible 100 km sugar cubes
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
        for idx, (name, sat) in enumerate(sats):
            error, pos, _ = sat.sgp4(jd, fr)
            if error != 0:
                continue
            x, y, z = pos
            cell = (int(x // BOX_KM), int(y // BOX_KM), int(z // BOX_KM))
            grid.setdefault(cell, []).append((idx, name, x, y, z))
            valid_count += 1

        total_brute_checks += valid_count * (valid_count - 1) // 2

        for (cx, cy, cz), members in grid.items():
            # Pairs inside the same cube
            count_in_cell = len(members)
            for i in range(count_in_cell):
                idx_a, name_a, x1, y1, z1 = members[i]
                for j in range(i + 1, count_in_cell):
                    idx_b, name_b, x2, y2, z2 = members[j]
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
                                "sat_a": name_a if idx_a < idx_b else name_b,
                                "sat_b": name_b if idx_a < idx_b else name_a,
                                "min_sq": d_sq,
                                "min_time": check_time,
                            }

            # Pairs across touching neighbor cubes
            for ox, oy, oz in NEIGHBOR_OFFSETS:
                neighbor = grid.get((cx + ox, cy + oy, cz + oz))
                if not neighbor:
                    continue
                for idx_a, name_a, x1, y1, z1 in members:
                    for idx_b, name_b, x2, y2, z2 in neighbor:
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
                                    "sat_a": name_a if idx_a < idx_b else name_b,
                                    "sat_b": name_b if idx_a < idx_b else name_a,
                                    "min_sq": d_sq,
                                    "min_time": check_time,
                                }

        if step > 0 and step % 24 == 0:
            hours_done = (step * STEP_MINUTES) // 60
            print(f"  Scanned {hours_done}/24 hours...")

    elapsed = time.time() - scan_start
    saved_pct = (1 - shortcut_checks / total_brute_checks) * 100 if total_brute_checks else 0

    # 3. 1-second photo-finish zoom on closest non-roommate pairs
    sorted_candidates = sorted(pair_stats.values(), key=lambda x: x["min_sq"])
    zoomed = []
    roommates_skipped = 0

    for pair in sorted_candidates:
        if len(zoomed) >= 40:
            break
        sat_a = sats[pair["idx_a"]][1]
        sat_b = sats[pair["idx_b"]][1]
        if are_roommates(sat_a, sat_b, start_time):
            roommates_skipped += 1
            continue
        fine_dist, fine_time = zoom_closest(
            sat_a, sat_b, pair["min_time"], start_time, end_time
        )
        if fine_dist is None:
            continue
        zoomed.append({
            **pair,
            "rough_km": math.sqrt(pair["min_sq"]),
            "fine_km": fine_dist,
            "fine_time": fine_time,
        })

    zoomed.sort(key=lambda x: x["fine_km"])

    def same_team(idx_1, idx_2):
        return idx_1 == idx_2 or are_roommates(sats[idx_1][1], sats[idx_2][1], start_time)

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
            level, label = classify_pass(item["fine_km"])
            top_unique.append({
                "sat_a": item["sat_a"],
                "sat_b": item["sat_b"],
                "rough_km": round(item["rough_km"], 1),
                "distance_km": round(item["fine_km"], 1),
                "time_utc": item["fine_time"].strftime("%Y-%m-%dT%H:%M:%SZ"),
                "risk_level": level,
                "risk_label": label,
            })
        if len(top_unique) >= 10:
            break

    # 4. Grab upcoming Florida rocket launches
    print()
    raw_launches = load_json_with_cache(LAUNCHES_URL, LAUNCHES_CACHE_FILE, "Florida launches")
    florida_launches = parse_florida_launches(raw_launches)

    # 5. Write everything into one neat handoff file for Next.js!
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
        "closest_passes": top_unique,
        "florida_launches": florida_launches,
    }
    with open(REPORT_FILE, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    # 6. Print a quick summary in Terminal
    print(f"\nDone in {elapsed:.1f}s! Skipped {saved_pct:.3f}% of pair checks.")
    print(f"Saved full dashboard report to: {REPORT_FILE}\n")

    print("Top 5 Unique Close Passes:")
    for rank, info in enumerate(top_unique[:5], start=1):
        pretty_time = info["time_utc"].replace("T", " ").replace("Z", " UTC")
        print(f"  {rank}. {info['sat_a']} & {info['sat_b']} -> {info['distance_km']:.1f} km at {pretty_time} [{info['risk_level']}]")

    print("\nUpcoming Florida Launches (Cape Canaveral / Kennedy Space Center):")
    if not florida_launches:
        print("  (No launches returned right now—try again in a moment!)")
    for rank, launch in enumerate(florida_launches, start=1):
        net_str = (
            launch["net_utc"][:16].replace("T", " ") + " UTC"
            if launch["has_exact_time"]
            else (launch["net_utc"] or "Date TBD")
        )
        print(f"  {rank}. {launch['name']}  [{launch['status_abbrev']}]")
        print(f"     {launch['pad']} | {launch['location']} | NET: {net_str}")


if __name__ == "__main__":
    main()
    