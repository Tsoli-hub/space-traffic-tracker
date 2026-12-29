import fs from "fs";
import path from "path";
import OrbitalMap from "./OrbitalMap";

interface ClosePass {
  sat_a: string;
  sat_b: string;
  rough_km: number;
  distance_km: number;
  within_data_blur?: boolean;
  rel_speed_kms?: number;
  rel_speed_mph?: number;
  angle_deg?: number;
  crossing_type?: string;
  altitude_km?: number;
  lat?: number;
  lon?: number;
  time_utc: string;
  risk_level: string;
  risk_label?: string;
}

interface FloridaLaunch {
  name: string;
  rocket: string;
  provider: string;
  mission: string;
  mission_type: string;
  orbit: string;
  pad: string;
  location: string;
  net_utc: string;
  has_exact_time: boolean;
  status_abbrev: string;
  status_name: string;
  webcast_live: boolean;
}

interface StatBar {
  label: string;
  count: number;
}

interface PairBreakdown {
  same_fleet: number;
  same_launch: number;
  cross_fleet: number;
}

interface SpaceReport {
  generated_at_utc: string;
  window_hours: number;
  satellites_tracked: number;
  elapsed_seconds: number;
  brute_force_checks: number;
  sugar_cube_checks: number;
  checks_skipped_pct: number;
  roommates_skipped: number;
  pair_breakdown?: PairBreakdown;
  orbit_bands?: StatBar[];
  top_fleets?: StatBar[];
  map_sample_size?: number;
  map_dots?: [number, number, number, number][];
  closest_passes: ClosePass[];
  florida_launches: FloridaLaunch[];
}

function loadReport(): SpaceReport {
  const reportPath = path.join(process.cwd(), "public", "space_report.json");
  const raw = fs.readFileSync(reportPath, "utf-8");
  return JSON.parse(raw) as SpaceReport;
}

function formatCompact(num: number): string {
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return num.toString();
}

function formatUtcTimestamp(iso: string, includeSeconds = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || "Date not set";

  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  };
  if (includeSeconds) {
    options.second = "2-digit";
  }

  return `${new Intl.DateTimeFormat("en-US", options).format(date)} UTC`;
}

function formatLaunchDate(launch: FloridaLaunch): string {
  if (!launch.net_utc) return "Date not set";
  if (!launch.has_exact_time) return launch.net_utc;

  const date = new Date(launch.net_utc);
  if (Number.isNaN(date.getTime())) return launch.net_utc;

  const isMonthEndPlaceholder =
    launch.status_abbrev === "TBD" && launch.net_utc.endsWith("T00:00:00Z");

  if (isMonthEndPlaceholder) {
    const dayOnly = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
    return `Earliest: ${dayOnly} (time not set)`;
  }

  return `Earliest: ${formatUtcTimestamp(launch.net_utc, false)}`;
}

function plainOrbitLabel(abbrev: string): string {
  const code = (abbrev || "").toUpperCase();
  if (code === "LEO") return "Low Earth Orbit";
  if (code === "MEO") return "Middle Orbit";
  if (code === "GEO" || code === "GTO") return "High Orbit";
  if (code === "LO" || code === "TLI") return "Moon Mission";
  if (code === "SSO") return "Sun-Synced Orbit";
  if (!code || code === "TBD") return "Orbit not set";
  return abbrev;
}

function plainLaunchStatus(status: string): { text: string; classes: string } {
  const code = status.toUpperCase();
  if (code === "GO") {
    return {
      text: "Cleared to launch",
      classes: "border-emerald-300 bg-emerald-50 text-emerald-800",
    };
  }
  if (code === "TBC") {
    return {
      text: "Time to confirm",
      classes: "border-purple-300 bg-purple-100 text-purple-900",
    };
  }
  if (code === "HOLD") {
    return {
      text: "On hold",
      classes: "border-amber-300 bg-amber-50 text-amber-900",
    };
  }
  return {
    text: "Date not set",
    classes: "border-zinc-300 bg-zinc-100 text-zinc-800",
  };
}

function getPassBadge(pass: ClosePass): { text: string; classes: string } {
  const level = pass.risk_level;
  if (level === "FAST_CLOSE") {
    return {
      text: pass.risk_label || "Fast close pass",
      classes: "border-rose-300 bg-rose-50 text-rose-800",
    };
  }
  if (level === "CLOSE_SLOW") {
    return {
      text: pass.risk_label || "Slower close pass",
      classes: "border-amber-300 bg-amber-50 text-amber-900",
    };
  }
  if (level === "WATCH" || level === "YELLOW") {
    return {
      text: pass.risk_label || "Keep an eye on it",
      classes: "border-purple-300 bg-purple-50 text-purple-900",
    };
  }
  if (level === "RED") {
    return {
      text: "Close pass",
      classes: "border-rose-300 bg-rose-50 text-rose-800",
    };
  }
  return {
    text: pass.risk_label || "Plenty of room",
    classes: "border-emerald-300 bg-emerald-50 text-emerald-800",
  };
}

function getFastestPassMph(passes: ClosePass[]): number | null {
  const speeds = passes
    .map((p) => p.rel_speed_mph)
    .filter((s): s is number => typeof s === "number");
  if (speeds.length === 0) return null;
  return Math.max(...speeds);
}

export default function HomePage() {
  const report = loadReport();
  const fastestMph = getFastestPassMph(report.closest_passes);
  const orbitBands = report.orbit_bands ?? [];
  const topFleets = report.top_fleets ?? [];
  const breakdown = report.pair_breakdown;
  const totalNearbyPairs = breakdown
    ? breakdown.same_fleet + breakdown.same_launch + breakdown.cross_fleet
    : 0;
  const maxOrbitCount = Math.max(...orbitBands.map((b) => b.count), 1);
  const maxFleetCount = Math.max(...topFleets.map((f) => f.count), 1);

  return (
    <div className="bg-telemetry-grid min-h-screen text-zinc-950">
      {/* Keyboard Skip Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-zinc-950 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white focus:shadow-lg focus:outline-2 focus:outline-offset-2 focus:outline-purple-300"
      >
        Skip to main content
      </a>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-6xl px-5 py-8 focus:outline-none sm:px-8 sm:py-12"
      >
        {/* Hero Header */}
        <header className="relative mb-8 overflow-hidden rounded-2xl border border-purple-900/40 bg-gradient-to-br from-zinc-950 via-[#1c0a38] to-purple-950 p-7 text-white shadow-xl shadow-purple-950/20 sm:p-10">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-purple-600/25 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-20 left-1/3 h-48 w-80 rounded-full bg-fuchsia-600/15 blur-3xl"
          />

          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <nav aria-label="Author profiles" className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-2 rounded-full border border-purple-300/40 bg-white/10 px-3 py-1 font-mono text-xs font-medium text-purple-100 backdrop-blur-sm">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-purple-300 shadow-[0_0_8px_rgba(216,180,254,0.9)]"
                  />
                  Built by Mariah Tsolirides
                </span>
                <a
                  href="https://www.linkedin.com/in/mariah-tsolirides-791b6175/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-purple-300/60 bg-purple-700/40 px-3 py-1 font-mono text-xs font-medium text-white backdrop-blur-sm transition-colors hover:border-purple-200 hover:bg-purple-600/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  LinkedIn <span aria-hidden="true">↗</span>
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
                <a
                  href="https://github.com/Tsoli-hub"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-white/30 bg-black/40 px-3 py-1 font-mono text-xs font-medium text-purple-100 backdrop-blur-sm transition-colors hover:border-purple-200 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  GitHub <span aria-hidden="true">↗</span>
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </nav>

              <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-5xl">
                <span className="bg-gradient-to-r from-white via-purple-100 to-purple-200 bg-clip-text text-transparent">
                  Space Traffic Tracker
                </span>
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-relaxed text-zinc-200 sm:text-base">
                Checks where thousands of active satellites are headed over the
                next {report.window_hours} hours, flags unrelated spacecraft
                crossing paths, and tracks upcoming Florida rocket launches.
              </p>
            </div>

            <div className="shrink-0 rounded-xl border border-white/20 bg-black/45 px-4 py-3 backdrop-blur-sm">
              <div className="font-mono text-[11px] uppercase tracking-wider text-purple-200">
                Last updated
              </div>
              <div className="mt-1 font-mono text-xs font-medium tabular-nums text-white">
                {formatUtcTimestamp(report.generated_at_utc, false)}
              </div>
            </div>
          </div>
        </header>

        {/* Top Summary Cards */}
        <section aria-labelledby="summary-heading" className="mb-10">
          <h2 id="summary-heading" className="sr-only">
            Key Scan Statistics
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white/95 shadow-sm shadow-purple-950/5">
              <div
                aria-hidden="true"
                className="h-1 bg-gradient-to-r from-zinc-950 via-purple-800 to-purple-500"
              />
              <div className="p-5">
                <div className="text-xs font-semibold text-zinc-700">
                  Satellites tracked
                </div>
                <div className="mt-2 font-mono text-3xl font-bold tabular-nums text-zinc-950">
                  {report.satellites_tracked.toLocaleString("en-US")}
                </div>
                <div className="mt-1.5 text-xs text-zinc-600">
                  Next {report.window_hours} hours ({report.roommates_skipped}{" "}
                  docked pairs set aside)
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white/95 shadow-sm shadow-purple-950/5">
              <div
                aria-hidden="true"
                className="h-1 bg-gradient-to-r from-zinc-950 via-purple-800 to-purple-500"
              />
              <div className="p-5">
                <div className="text-xs font-semibold text-zinc-700">
                  Fastest crossing speed
                </div>
                <div className="mt-2 font-mono text-3xl font-bold tabular-nums text-zinc-950">
                  {fastestMph ? `${formatCompact(fastestMph)} mph` : "—"}
                </div>
                <div className="mt-1.5 text-xs text-zinc-600">
                  Peak speed among top 10 passes
                </div>
              </div>
            </div>

            {/* Highlighted Efficiency Card */}
            <div className="relative overflow-hidden rounded-xl border border-purple-900/30 bg-gradient-to-br from-zinc-950 via-[#220c45] to-purple-800 p-5 text-white shadow-lg shadow-purple-950/15">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-fuchsia-500/25 blur-2xl"
              />
              <div className="relative">
                <div className="text-xs font-semibold text-purple-100">
                  Checks skipped by shortcut
                </div>
                <div className="mt-2 font-mono text-3xl font-bold tabular-nums text-white">
                  {report.checks_skipped_pct.toFixed(3)}%
                </div>
                <div className="mt-1.5 font-mono text-xs text-purple-100">
                  {formatCompact(report.brute_force_checks)} →{" "}
                  {formatCompact(report.sugar_cube_checks)} checks
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white/95 shadow-sm shadow-purple-950/5">
              <div
                aria-hidden="true"
                className="h-1 bg-gradient-to-r from-zinc-950 via-purple-800 to-purple-500"
              />
              <div className="p-5">
                <div className="text-xs font-semibold text-zinc-700">
                  24-hour scan speed
                </div>
                <div className="mt-2 font-mono text-3xl font-bold tabular-nums text-zinc-950">
                  {report.elapsed_seconds.toFixed(1)}s
                </div>
                <div className="mt-1.5 text-xs text-zinc-600">
                  Using 100 km space grid boxes
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Orbit & Fleet Traffic Snapshot */}
        {(orbitBands.length > 0 || topFleets.length > 0) && (
          <section aria-labelledby="traffic-heading" className="mb-12">
            <div className="mb-4">
              <div className="font-mono text-xs font-semibold uppercase tracking-widest text-purple-800">
                Traffic Snapshot
              </div>
              <h2
                id="traffic-heading"
                className="mt-1 text-2xl font-bold tracking-tight text-zinc-950"
              >
                Where the Traffic Lives
              </h2>
              {totalNearbyPairs > 0 && breakdown && (
                <p className="mt-1 text-sm text-zinc-700">
                  Out of{" "}
                  <span className="font-mono font-semibold text-zinc-950">
                    {totalNearbyPairs.toLocaleString("en-US")}
                  </span>{" "}
                  pairs passing within 100 km today:{" "}
                  <span className="font-semibold text-purple-900">
                    {breakdown.same_fleet.toLocaleString("en-US")}
                  </span>{" "}
                  were from the same fleet,{" "}
                  <span className="font-semibold text-zinc-950">
                    {breakdown.same_launch.toLocaleString("en-US")}
                  </span>{" "}
                  launched on the same rocket, and{" "}
                  <span className="font-semibold text-zinc-950">
                    {breakdown.cross_fleet.toLocaleString("en-US")}
                  </span>{" "}
                  were different fleets crossing paths.
                </p>
              )}
            </div>

            <OrbitalMap
              dots={report.map_dots ?? []}
              passes={report.closest_passes}
              totalSatellites={report.satellites_tracked}
            />

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Altitude Lanes */}
              <div className="rounded-2xl border border-zinc-200 bg-white/95 p-5 shadow-sm shadow-purple-950/5">
                <h3 className="text-sm font-bold text-zinc-950">
                  Satellites by height above Earth
                </h3>
                <p className="mt-0.5 text-xs text-zinc-600">
                  Most traffic crowds into the 450–650 km lane.
                </p>
                <ul className="mt-4 space-y-3">
                  {orbitBands.map((band) => {
                    const widthPct = Math.max(
                      (band.count / maxOrbitCount) * 100,
                      band.count > 0 ? 2 : 0
                    );
                    return (
                      <li key={band.label}>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-zinc-800">
                            {band.label}
                          </span>
                          <span className="font-mono font-semibold tabular-nums text-zinc-950">
                            {band.count.toLocaleString("en-US")}
                          </span>
                        </div>
                        <div
                          aria-hidden="true"
                          className="mt-1 h-2.5 overflow-hidden rounded-full bg-purple-100"
                        >
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-zinc-950 via-purple-800 to-fuchsia-600"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Biggest Fleets */}
              <div className="rounded-2xl border border-zinc-200 bg-white/95 p-5 shadow-sm shadow-purple-950/5">
                <h3 className="text-sm font-bold text-zinc-950">
                  Biggest active satellite fleets
                </h3>
                <p className="mt-0.5 text-xs text-zinc-600">
                  Known mega-fleets coordinate their own lane spacing.
                </p>
                <ul className="mt-4 space-y-3">
                  {topFleets.map((fleet) => {
                    const widthPct = Math.max(
                      (fleet.count / maxFleetCount) * 100,
                      fleet.count > 0 ? 2 : 0
                    );
                    return (
                      <li key={fleet.label}>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-zinc-800">
                            {fleet.label}
                          </span>
                          <span className="font-mono font-semibold tabular-nums text-zinc-950">
                            {fleet.count.toLocaleString("en-US")}
                          </span>
                        </div>
                        <div
                          aria-hidden="true"
                          className="mt-1 h-2.5 overflow-hidden rounded-full bg-zinc-200"
                        >
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-purple-950 via-purple-700 to-purple-500"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </section>
        )}

        {/* Close Approaches Table */}
        <section aria-labelledby="passes-heading" className="mb-12">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="font-mono text-xs font-semibold uppercase tracking-widest text-purple-800">
                Close Passes
              </div>
              <h2
                id="passes-heading"
                className="mt-1 text-2xl font-bold tracking-tight text-zinc-950"
              >
                Closest Passes Between Different Fleets
              </h2>
              <p className="mt-1 text-sm text-zinc-700">
                Same-company and same-rocket neighbors are filtered out so every
                row shows two unrelated spacecraft crossing near each other.
              </p>
            </div>
            <ul className="flex flex-wrap gap-2 text-xs font-medium">
              <li className="rounded-full border border-rose-300 bg-rose-50 px-2.5 py-1 text-rose-800">
                Fast close pass
              </li>
              <li className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-amber-900">
                Slower close pass
              </li>
              <li className="rounded-full border border-purple-300 bg-purple-50 px-2.5 py-1 text-purple-900">
                Keep an eye on it
              </li>
              <li className="rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-emerald-800">
                Plenty of room
              </li>
            </ul>
          </div>

          <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm shadow-purple-950/10">
            <div
              role="region"
              aria-label="Closest passes between different fleets table"
              tabIndex={0}
              className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-purple-700"
            >
              <table className="w-full min-w-[780px] text-left text-sm">
                <caption className="sr-only">
                  Top {report.closest_passes.length} closest orbital passes
                  between unrelated satellite fleets over the next{" "}
                  {report.window_hours} hours, including gap distance, crossing
                  speed, altitude, UTC timestamp, and watch level.
                </caption>
                <thead>
                  <tr className="bg-gradient-to-r from-zinc-950 via-[#1f0a3d] to-purple-950 font-mono text-xs uppercase tracking-wider text-purple-100">
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      #
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      Spacecraft Pair
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      Closest Gap
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      Crossing Speed
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      Height
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      When (UTC)
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-medium">
                      Watch Level
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/80">
                  {report.closest_passes.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-4 py-10 text-center text-zinc-700"
                      >
                        No close passes between different fleets recorded in
                        this window.
                      </td>
                    </tr>
                  ) : (
                    report.closest_passes.map((pass, idx) => {
                      const badge = getPassBadge(pass);
                      return (
                        <tr
                          key={`${pass.sat_a}-${pass.sat_b}-${pass.time_utc}`}
                          className="transition-colors hover:bg-purple-50/70"
                        >
                          <td className="px-4 py-3.5 font-mono text-xs font-medium tabular-nums text-zinc-600">
                            {String(idx + 1).padStart(2, "0")}
                          </td>
                          <th
                            scope="row"
                            className="px-4 py-3.5 font-normal text-left"
                          >
                            <div className="font-mono text-xs font-semibold text-zinc-950 sm:text-[13px]">
                              {pass.sat_a}
                            </div>
                            <div className="font-mono text-xs text-zinc-600">
                              &amp; {pass.sat_b}
                            </div>
                          </th>
                          <td className="px-4 py-3.5">
                            <div className="font-mono text-sm font-bold tabular-nums text-purple-950">
                              {pass.distance_km.toFixed(1)} km
                            </div>
                            {pass.within_data_blur ? (
                              <span className="mt-1 inline-block rounded bg-zinc-200/80 px-1.5 py-0.5 text-[11px] font-medium text-zinc-800">
                                Inside ~1 km data blur
                              </span>
                            ) : (
                              <div className="text-xs text-zinc-600">
                                10-min check: {pass.rough_km.toFixed(1)} km
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3.5">
                            {typeof pass.rel_speed_mph === "number" ? (
                              <>
                                <div className="font-mono text-xs font-semibold tabular-nums text-zinc-950">
                                  {pass.rel_speed_mph.toLocaleString("en-US")}{" "}
                                  mph
                                </div>
                                <div className="text-xs text-zinc-600">
                                  {pass.crossing_type || "Crossing"} (
                                  {pass.angle_deg ?? 0}°)
                                </div>
                              </>
                            ) : (
                              <span className="text-xs text-zinc-600">
                                Not available
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs tabular-nums text-zinc-800">
                            {typeof pass.altitude_km === "number"
                              ? `~${pass.altitude_km.toLocaleString("en-US")} km`
                              : "Not available"}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs tabular-nums text-zinc-800">
                            {formatUtcTimestamp(pass.time_utc, true)}
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.classes}`}
                            >
                              {badge.text}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <p className="mt-3 text-xs leading-relaxed text-zinc-700">
            Why the &ldquo;~1 km data blur&rdquo; note? Free public satellite
            positions are usually accurate to roughly 1 km—so a reading like 0.4
            km does not mean a guaranteed collision. Real space agencies use
            much sharper radar tracking to decide if a satellite needs to move.
          </p>
        </section>

        {/* Upcoming Florida Launches */}
        <section aria-labelledby="launches-heading" className="mb-12">
          <div className="mb-5">
            <div className="font-mono text-xs font-semibold uppercase tracking-widest text-purple-800">
              Florida Rockets
            </div>
            <h2
              id="launches-heading"
              className="mt-1 text-2xl font-bold tracking-tight text-zinc-950"
            >
              Upcoming Florida Launches
            </h2>
            <p className="mt-1 text-sm text-zinc-700">
              Next scheduled rockets lifting off from Cape Canaveral and
              Kennedy Space Center.
            </p>
          </div>

          {report.florida_launches.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 bg-white p-6 text-sm text-zinc-700">
              No Florida launches were returned on the last refresh.
            </div>
          ) : (
            <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {report.florida_launches.map((launch, idx) => {
                const statusInfo = plainLaunchStatus(launch.status_abbrev);
                return (
                  <li key={`${launch.name}-${idx}`} className="flex">
                    <article className="group flex w-full flex-col justify-between overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm shadow-purple-950/5 transition-all hover:-translate-y-0.5 hover:border-purple-400/70 hover:shadow-md hover:shadow-purple-950/10">
                      <div
                        aria-hidden="true"
                        className="h-1 bg-gradient-to-r from-zinc-950 via-purple-800 to-fuchsia-600 opacity-85 transition-opacity group-hover:opacity-100"
                      />
                      <div className="flex flex-1 flex-col justify-between p-5">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <span className="rounded-md bg-gradient-to-r from-zinc-950 to-purple-900 px-2.5 py-0.5 text-xs font-medium text-purple-100">
                              {plainOrbitLabel(launch.orbit)}
                            </span>
                            <span
                              title={launch.status_name}
                              className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusInfo.classes}`}
                            >
                              {statusInfo.text}
                            </span>
                          </div>
                          <h3 className="mt-3.5 text-base font-bold leading-snug text-zinc-950">
                            {launch.name}
                          </h3>
                          <p className="mt-1 text-xs font-medium text-zinc-700">
                            {launch.provider} • {launch.mission_type}
                          </p>
                        </div>

                        <div className="mt-5 space-y-1.5 border-t border-zinc-200 pt-3.5 text-xs text-zinc-800">
                          <div>
                            <span className="font-semibold text-zinc-600">
                              Launch pad:{" "}
                            </span>
                            {launch.pad}
                          </div>
                          <div>
                            <span className="font-semibold text-zinc-600">
                              Location:{" "}
                            </span>
                            {launch.location}
                          </div>
                          <div className="pt-1.5 font-mono text-xs font-semibold tabular-nums text-purple-900">
                            {formatLaunchDate(launch)}
                          </div>
                        </div>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Footer & Accessibility Statement */}
        <footer className="flex flex-col gap-4 border-t border-zinc-300 pt-6 text-xs text-zinc-700 sm:flex-row sm:items-center sm:justify-between">
          <div className="max-w-xl space-y-1.5">
            <p>
              Educational portfolio project built with public satellite orbit
              data and Florida rocket schedules. Not for real flight-safety
              decisions.
            </p>
            <p>
              <strong className="text-zinc-950">Accessibility:</strong> Designed
              to target WCAG 2.2 Level AA with full keyboard navigation, screen
              reader labels, and high-contrast colors. Run into a barrier?
              Please message me on{" "}
              <a
                href="https://www.linkedin.com/in/mariah-tsolirides-791b6175/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-purple-900 underline underline-offset-2 hover:text-purple-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700"
              >
                LinkedIn
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
              .
            </p>
          </div>
          <a
            href="https://github.com/Tsoli-hub/space-traffic-tracker"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-fit shrink-0 items-center gap-2 rounded-lg bg-gradient-to-r from-zinc-950 via-purple-900 to-purple-700 px-4 py-2.5 font-mono text-xs font-medium text-white shadow-sm shadow-purple-950/20 transition-colors hover:from-purple-950 hover:to-fuchsia-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700"
          >
            View Source on GitHub <span aria-hidden="true">→</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </footer>
      </main>
    </div>
  );
}
