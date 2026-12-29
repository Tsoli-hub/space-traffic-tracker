"use client";

import { useEffect, useRef, useState } from "react";

export interface MapClosePass {
  sat_a: string;
  sat_b: string;
  distance_km: number;
  within_data_blur?: boolean;
  rel_speed_mph?: number;
  crossing_type?: string;
  altitude_km?: number;
  lat?: number;
  lon?: number;
  time_utc: string;
  risk_level: string;
  risk_label?: string;
}

interface OrbitalMapProps {
  dots: [number, number, number, number][];
  passes: MapClosePass[];
  totalSatellites: number;
}

const W = 960;
const H = 440;
const PAD = { top: 24, right: 24, bottom: 36, left: 68 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;
const MAX_ALT_KM = 2000;

// Cape Canaveral / Kennedy Space Center coordinates
const FLORIDA_PAD = { lat: 28.5, lon: -80.6 };

function toGlobeXY(lat: number, lon: number): { x: number; y: number } {
  return {
    x: PAD.left + ((lon + 180) / 360) * PLOT_W,
    y: PAD.top + ((90 - lat) / 180) * PLOT_H,
  };
}

function toLayerXY(lat: number, altKm: number): { x: number; y: number } {
  const clampedAlt = Math.max(0, Math.min(altKm, MAX_ALT_KM));
  return {
    x: PAD.left + ((lat + 90) / 180) * PLOT_W,
    y: PAD.top + (1 - clampedAlt / MAX_ALT_KM) * PLOT_H,
  };
}

function toPercent(x: number, y: number): { left: string; top: string } {
  return {
    left: `${(x / W) * 100}%`,
    top: `${(y / H) * 100}%`,
  };
}

// High-contrast pin colors (>= 4.5:1 text contrast)
function pinColors(level: string): string {
  if (level === "FAST_CLOSE" || level === "RED") {
    return "bg-rose-700 border-white text-white shadow-rose-900/50";
  }
  if (level === "CLOSE_SLOW") {
    return "bg-amber-400 border-zinc-950 text-zinc-950 shadow-amber-900/40";
  }
  if (level === "WATCH" || level === "YELLOW") {
    return "bg-purple-700 border-white text-white shadow-purple-900/50";
  }
  return "bg-emerald-400 border-zinc-950 text-zinc-950 shadow-emerald-900/40";
}

function badgeColors(level: string): string {
  if (level === "FAST_CLOSE" || level === "RED") {
    return "border-rose-300 bg-rose-50 text-rose-800";
  }
  if (level === "CLOSE_SLOW") {
    return "border-amber-300 bg-amber-50 text-amber-900";
  }
  if (level === "WATCH" || level === "YELLOW") {
    return "border-purple-300 bg-purple-50 text-purple-900";
  }
  return "border-emerald-300 bg-emerald-50 text-emerald-800";
}

function formatUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }).format(date)} UTC`;
}

function formatLatLon(lat?: number, lon?: number): string {
  if (typeof lat !== "number" || typeof lon !== "number") return "Location not set";
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(1)}°${ns}, ${Math.abs(lon).toFixed(1)}°${ew}`;
}

export default function OrbitalMap({
  dots,
  passes,
  totalSatellites,
}: OrbitalMapProps) {
  const [mode, setMode] = useState<"globe" | "layers">("globe");
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const above2000Count = dots.filter((d) => d[2] > MAX_ALT_KM).length;
  const activePass = passes[selectedIdx] ?? passes[0] ?? null;

  const canvasDescription =
    mode === "globe"
      ? `World latitude and longitude chart plotting ${dots.length.toLocaleString("en-US")} sampled active satellites out of ${totalSatellites.toLocaleString("en-US")}. Purple circles represent major fleets, gray squares represent other satellites, a cyan marker notes Cape Canaveral in Florida, and numbered buttons mark the ${passes.length} closest passes between different fleets.`
      : `Altitude versus latitude chart plotting ${dots.length - above2000Count} sampled satellites between Earth's surface and 2,000 km altitude, with ${above2000Count} higher satellites omitted from this view. A highlighted horizontal band marks the crowded 450 to 650 km lane. Numbered buttons mark the ${passes.length} closest passes between different fleets.`;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#0b0714");
    bg.addColorStop(0.5, "#190b34");
    bg.addColorStop(1, "#090510");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(
      W * 0.5,
      H * 0.5,
      40,
      W * 0.5,
      H * 0.5,
      W * 0.55
    );
    glow.addColorStop(0, "rgba(168, 85, 247, 0.14)");
    glow.addColorStop(1, "rgba(168, 85, 247, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";

    if (mode === "globe") {
      const lats = [-90, -60, -30, 0, 30, 60, 90];
      for (const lat of lats) {
        const { y } = toGlobeXY(lat, 0);
        ctx.beginPath();
        ctx.setLineDash(lat === 0 ? [6, 4] : []);
        ctx.strokeStyle =
          lat === 0 ? "rgba(216, 180, 254, 0.42)" : "rgba(255, 255, 255, 0.10)";
        ctx.lineWidth = lat === 0 ? 1.2 : 1;
        ctx.moveTo(PAD.left, y);
        ctx.lineTo(W - PAD.right, y);
        ctx.stroke();

        ctx.fillStyle =
          lat === 0 ? "rgba(243, 232, 255, 0.96)" : "rgba(228, 228, 231, 0.92)";
        ctx.textAlign = "right";
        const label =
          lat === 0
            ? "Equator"
            : lat === 90
              ? "90°N"
              : lat === -90
                ? "90°S"
                : lat > 0
                  ? `${lat}°N`
                  : `${Math.abs(lat)}°S`;
        ctx.fillText(label, PAD.left - 8, y);
      }

      const lons = [-180, -120, -60, 0, 60, 120, 180];
      for (const lon of lons) {
        const { x } = toGlobeXY(0, lon);
        ctx.beginPath();
        ctx.setLineDash(lon === 0 ? [4, 4] : []);
        ctx.strokeStyle =
          lon === 0 ? "rgba(216, 180, 254, 0.28)" : "rgba(255, 255, 255, 0.10)";
        ctx.lineWidth = 1;
        ctx.moveTo(x, PAD.top);
        ctx.lineTo(x, H - PAD.bottom);
        ctx.stroke();

        ctx.fillStyle = "rgba(228, 228, 231, 0.92)";
        ctx.textAlign = "center";
        const label =
          lon === 0
            ? "0°"
            : lon === 180 || lon === -180
              ? `${Math.abs(lon)}°`
              : lon > 0
                ? `${lon}°E`
                : `${Math.abs(lon)}°W`;
        ctx.fillText(label, x, H - PAD.bottom + 18);
      }
      ctx.setLineDash([]);

      // Distinct shapes + colors so color-blind users can tell fleets from other satellites
      for (const [lat, lon, , isFleet] of dots) {
        const { x, y } = toGlobeXY(lat, lon);
        if (isFleet === 1) {
          ctx.fillStyle = "rgba(216, 180, 254, 0.78)";
          ctx.beginPath();
          ctx.arc(x, y, 1.9, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = "rgba(226, 232, 240, 0.65)";
          ctx.fillRect(x - 1.3, y - 1.3, 2.6, 2.6);
        }
      }
    } else {
      const bandTop = toLayerXY(0, 650).y;
      const bandBottom = toLayerXY(0, 450).y;
      ctx.fillStyle = "rgba(168, 85, 247, 0.16)";
      ctx.fillRect(PAD.left, bandTop, PLOT_W, bandBottom - bandTop);

      const alts = [0, 500, 1000, 1500, 2000];
      for (const alt of alts) {
        const { y } = toLayerXY(0, alt);
        ctx.beginPath();
        ctx.setLineDash(alt === 500 ? [5, 4] : []);
        ctx.strokeStyle =
          alt === 0 ? "rgba(216, 180, 254, 0.44)" : "rgba(255, 255, 255, 0.10)";
        ctx.lineWidth = alt === 0 ? 1.2 : 1;
        ctx.moveTo(PAD.left, y);
        ctx.lineTo(W - PAD.right, y);
        ctx.stroke();

        ctx.fillStyle = "rgba(228, 228, 231, 0.92)";
        ctx.textAlign = "right";
        ctx.fillText(
          alt === 0 ? "Earth" : `${alt.toLocaleString("en-US")} km`,
          PAD.left - 8,
          y
        );
      }
      ctx.setLineDash([]);

      ctx.fillStyle = "rgba(243, 232, 255, 0.92)";
      ctx.textAlign = "left";
      ctx.fillText("Main traffic lane (450–650 km)", PAD.left + 8, bandTop - 10);

      const lats = [-90, -60, -30, 0, 30, 60, 90];
      for (const lat of lats) {
        const { x } = toLayerXY(lat, 0);
        ctx.beginPath();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
        ctx.lineWidth = 1;
        ctx.moveTo(x, PAD.top);
        ctx.lineTo(x, H - PAD.bottom);
        ctx.stroke();

        ctx.fillStyle = "rgba(228, 228, 231, 0.92)";
        ctx.textAlign = "center";
        const label =
          lat === 0
            ? "Equator"
            : lat > 0
              ? `${lat}°N`
              : `${Math.abs(lat)}°S`;
        ctx.fillText(label, x, H - PAD.bottom + 18);
      }

      for (const [lat, , altKm, isFleet] of dots) {
        if (altKm > MAX_ALT_KM) continue;
        const { x, y } = toLayerXY(lat, altKm);
        if (isFleet === 1) {
          ctx.fillStyle = "rgba(216, 180, 254, 0.82)";
          ctx.beginPath();
          ctx.arc(x, y, 2.0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = "rgba(226, 232, 240, 0.68)";
          ctx.fillRect(x - 1.4, y - 1.4, 2.8, 2.8);
        }
      }
    }
  }, [mode, dots]);

  if (dots.length === 0) {
    return null;
  }

  const flPos = toGlobeXY(FLORIDA_PAD.lat, FLORIDA_PAD.lon);
  const flPercent = toPercent(flPos.x, flPos.y);

  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-zinc-200 bg-white/95 shadow-sm shadow-purple-950/10">
      {/* Top Bar */}
      <div className="flex flex-col gap-3 border-b border-zinc-200/80 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-bold text-zinc-950">
            Live Sky Map ({dots.length.toLocaleString("en-US")} of{" "}
            {totalSatellites.toLocaleString("en-US")} satellites shown)
          </h3>
          <p className="mt-0.5 text-xs text-zinc-700">
            {mode === "globe"
              ? "Positions over Earth at the last update. Numbered buttons mark the top 10 close passes (also listed in the table below)."
              : "Height above Earth vs. North–South position, showing how big fleets stack into tight layers."}
          </p>
        </div>

        <div
          role="group"
          aria-label="Choose sky map view"
          className="inline-flex shrink-0 rounded-lg border border-zinc-300 bg-zinc-100 p-1 text-xs font-medium"
        >
          <button
            type="button"
            aria-pressed={mode === "globe"}
            onClick={() => setMode("globe")}
            className={`cursor-pointer rounded-md px-3 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700 ${
              mode === "globe"
                ? "bg-gradient-to-r from-zinc-950 to-purple-800 text-white shadow-sm"
                : "text-zinc-800 hover:bg-white hover:text-zinc-950"
            }`}
          >
            Over Earth
          </button>
          <button
            type="button"
            aria-pressed={mode === "layers"}
            onClick={() => setMode("layers")}
            className={`cursor-pointer rounded-md px-3 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700 ${
              mode === "layers"
                ? "bg-gradient-to-r from-zinc-950 to-purple-800 text-white shadow-sm"
                : "text-zinc-800 hover:bg-white hover:text-zinc-950"
            }`}
          >
            By Height
          </button>
        </div>
      </div>

      {/* Interactive Plot Area */}
      <div className="p-4 sm:p-5">
        <div className="relative aspect-[960/440] w-full overflow-hidden rounded-xl border border-purple-900/30 shadow-inner">
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={canvasDescription}
            className="block h-full w-full"
          >
            {canvasDescription}
          </canvas>

          {/* Cape Canaveral launch pad pin (decorative; described in canvas aria-label) */}
          {mode === "globe" && (
            <div
              style={flPercent}
              aria-hidden="true"
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center"
            >
              <span className="h-2.5 w-2.5 rotate-45 border border-zinc-950 bg-cyan-300 shadow-[0_0_8px_rgba(103,232,249,0.9)]" />
              <span className="mt-1 rounded bg-black/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                FL Pad
              </span>
            </div>
          )}

          {/* Numbered Close-Pass Pins (minimum 24x24 CSS px target size) */}
          {passes.map((pass, idx) => {
            if (typeof pass.lat !== "number" || typeof pass.lon !== "number") {
              return null;
            }
            const alt = typeof pass.altitude_km === "number" ? pass.altitude_km : 550;
            const point =
              mode === "globe"
                ? toGlobeXY(pass.lat, pass.lon)
                : toLayerXY(pass.lat, alt);
            const pct = toPercent(point.x, point.y);
            const isSelected = idx === selectedIdx;

            return (
              <button
                key={`${pass.sat_a}-${pass.sat_b}-${idx}`}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedIdx(idx)}
                onFocus={() => setSelectedIdx(idx)}
                onMouseEnter={() => setSelectedIdx(idx)}
                style={pct}
                aria-label={`Pass ${idx + 1}: ${pass.sat_a} and ${pass.sat_b}, ${pass.distance_km.toFixed(1)} km apart`}
                className={`absolute -translate-x-1/2 -translate-y-1/2 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border font-mono text-xs font-bold shadow-md transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 ${pinColors(pass.risk_level)} ${
                  isSelected
                    ? "z-20 scale-115 ring-2 ring-white"
                    : "z-10 hover:scale-110"
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>

        {/* Legend Row */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-700">
          <ul className="flex flex-wrap items-center gap-4">
            <li className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full bg-purple-400 border border-purple-900/40"
              />
              Big fleets (circles)
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 bg-slate-500 border border-zinc-700/40"
              />
              Other satellites (squares)
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full bg-rose-700"
              />
              Fast close pass
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full bg-amber-400 border border-zinc-900/50"
              />
              Slower close pass
            </li>
          </ul>
          {mode === "layers" && above2000Count > 0 && (
            <span className="text-zinc-600">
              +{above2000Count} of the shown satellites orbit higher than 2,000 km
            </span>
          )}
        </div>

        {/* Quick-Pick Pills & Screen-Reader Live Detail Strip */}
        {activePass && (
          <div className="mt-4 rounded-xl border border-purple-200 bg-gradient-to-r from-purple-50/90 via-white to-zinc-50 p-4">
            <div
              role="group"
              aria-label="Pick a close pass to inspect"
              className="mb-3 flex flex-wrap items-center gap-2"
            >
              <span className="mr-1 text-xs font-medium text-zinc-700">
                Pick a pass:
              </span>
              {passes.map((pass, idx) => (
                <button
                  key={`${pass.sat_a}-${pass.sat_b}-pill-${idx}`}
                  type="button"
                  aria-pressed={idx === selectedIdx}
                  aria-label={`Pass ${idx + 1}: ${pass.sat_a} and ${pass.sat_b}`}
                  onClick={() => setSelectedIdx(idx)}
                  className={`h-8 w-8 cursor-pointer rounded-full font-mono text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-700 ${
                    idx === selectedIdx
                      ? "bg-gradient-to-r from-zinc-950 to-purple-800 text-white"
                      : "border border-zinc-300 bg-white text-zinc-800 hover:bg-purple-100"
                  }`}
                >
                  {idx + 1}
                </button>
              ))}
            </div>

            <div
              aria-live="polite"
              aria-atomic="true"
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-bold text-zinc-950">
                    #{selectedIdx + 1}: {activePass.sat_a} &amp; {activePass.sat_b}
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badgeColors(activePass.risk_level)}`}
                  >
                    {activePass.risk_label || "Close pass"}
                  </span>
                </div>
                <p className="mt-1 font-mono text-xs text-zinc-700">
                  {formatUtc(activePass.time_utc)} •{" "}
                  {formatLatLon(activePass.lat, activePass.lon)}
                  {typeof activePass.altitude_km === "number"
                    ? ` • ~${activePass.altitude_km.toLocaleString("en-US")} km up`
                    : ""}
                </p>
              </div>

              <div className="flex shrink-0 gap-4 font-mono text-xs">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-600">
                    Closest gap
                  </div>
                  <div className="text-sm font-bold text-purple-950">
                    {activePass.distance_km.toFixed(1)} km
                  </div>
                </div>
                {typeof activePass.rel_speed_mph === "number" && (
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-600">
                      Crossing speed
                    </div>
                    <div className="text-sm font-bold text-zinc-950">
                      {activePass.rel_speed_mph.toLocaleString("en-US")} mph
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
