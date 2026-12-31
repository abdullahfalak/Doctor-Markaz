"use client";

import { MouseEvent, useState } from "react";
import { PESHAWAR_MAP_BOUNDS, type Coordinates } from "@/lib/marketplaceApi";

type MapPinPoint = {
  label: string;
  coordinates: Coordinates;
  tone: "patient" | "partner" | "rider";
};

function projectToPercent(coords: Coordinates): { leftPct: number; topPct: number } {
  const latSpan = PESHAWAR_MAP_BOUNDS.maxLat - PESHAWAR_MAP_BOUNDS.minLat;
  const lngSpan = PESHAWAR_MAP_BOUNDS.maxLng - PESHAWAR_MAP_BOUNDS.minLng;
  const clampedLat = Math.max(
    PESHAWAR_MAP_BOUNDS.minLat,
    Math.min(PESHAWAR_MAP_BOUNDS.maxLat, coords.latitude)
  );
  const clampedLng = Math.max(
    PESHAWAR_MAP_BOUNDS.minLng,
    Math.min(PESHAWAR_MAP_BOUNDS.maxLng, coords.longitude)
  );
  const leftPct = ((clampedLng - PESHAWAR_MAP_BOUNDS.minLng) / lngSpan) * 100;
  const topPct = ((PESHAWAR_MAP_BOUNDS.maxLat - clampedLat) / latSpan) * 100;
  return { leftPct, topPct };
}

function unprojectFromPercent(leftPct: number, topPct: number): Coordinates {
  const latSpan = PESHAWAR_MAP_BOUNDS.maxLat - PESHAWAR_MAP_BOUNDS.minLat;
  const lngSpan = PESHAWAR_MAP_BOUNDS.maxLng - PESHAWAR_MAP_BOUNDS.minLng;
  const latitude =
    PESHAWAR_MAP_BOUNDS.maxLat - (Math.max(0, Math.min(100, topPct)) / 100) * latSpan;
  const longitude =
    PESHAWAR_MAP_BOUNDS.minLng + (Math.max(0, Math.min(100, leftPct)) / 100) * lngSpan;
  return {
    latitude: Number(latitude.toFixed(6)),
    longitude: Number(longitude.toFixed(6)),
  };
}

const PESHAWAR_LANDMARKS: Array<{
  name: string;
  lat: number;
  lng: number;
  labelClass: string;
  hideInNarrow?: boolean;
}> = [
  {
    name: "Hayatabad",
    lat: 33.9965,
    lng: 71.4342,
    labelClass: "top-2.5 left-1/2 -translate-x-[18%]",
  },
  {
    name: "Board Bazar",
    lat: 34.0022,
    lng: 71.4664,
    labelClass: "top-6 left-1/2 -translate-x-1/2",
    hideInNarrow: true,
  },
  {
    name: "University Town",
    lat: 34.0001,
    lng: 71.4911,
    labelClass: "bottom-2.5 left-1/2 -translate-x-1/2",
  },
  {
    name: "Cantt",
    lat: 34.0012,
    lng: 71.5318,
    labelClass: "bottom-7 left-1/2 -translate-x-1/2",
    hideInNarrow: true,
  },
  {
    name: "Saddar",
    lat: 34.0056,
    lng: 71.5453,
    labelClass: "top-2.5 left-1/2 -translate-x-1/2",
  },
  {
    name: "Dabgari Gardens",
    lat: 34.0091,
    lng: 71.5632,
    labelClass: "bottom-2.5 left-1/2 -translate-x-[22%]",
  },
  {
    name: "Ring Road",
    lat: 33.9688,
    lng: 71.5194,
    labelClass: "top-2.5 left-1/2 -translate-x-1/2",
  },
];

export function LocationPinMap({
  mode = "picker",
  coordinates,
  locationConsentGranted,
  address,
  onAddressChange,
  onCoordinatesChange,
  onRevokeLocation,
  revokingLocation,
  pickupPoint,
  riderPoint,
  assignmentStatusLabel,
  trackingStoppedReason,
}: {
  mode?: "picker" | "tracking";
  coordinates: Coordinates | null;
  locationConsentGranted: boolean;
  address?: string;
  onAddressChange?: (val: string) => void;
  onCoordinatesChange?: (coords: Coordinates, consentGranted: boolean) => void;
  onRevokeLocation?: () => void | Promise<boolean | void>;
  revokingLocation?: boolean;
  pickupPoint?: MapPinPoint | null;
  riderPoint?: MapPinPoint | null;
  assignmentStatusLabel?: string;
  trackingStoppedReason?: string | null;
}) {
  const [geoLoading, setGeoLoading] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [geoError, setGeoError] = useState("");
  const [permissionNotice, setPermissionNotice] = useState("");

  const handleRequestDeviceLocation = () => {
    setGeoError("");
    setPermissionNotice("");

    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGeoError("Device geolocation is not supported in this browser. You can still enter your Peshawar address manually or place a pin below.");
      return;
    }

    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeoLoading(false);
        const nextCoords: Coordinates = {
          latitude: Number(position.coords.latitude.toFixed(6)),
          longitude: Number(position.coords.longitude.toFixed(6)),
        };
        onCoordinatesChange?.(nextCoords, true);
        setPermissionNotice(
          "Current location captured with your explicit permission. You can adjust the pin or revoke sharing anytime."
        );
      },
      (err) => {
        setGeoLoading(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoError(
            "Location permission was denied. Doctor Markaz will never track your location without consent."
          );
        } else {
          setGeoError("Unable to retrieve device GPS coordinates right now.");
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const handleMapClick = (e: MouseEvent<HTMLDivElement>) => {
    if (mode !== "picker" || !onCoordinatesChange) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const leftPct = ((e.clientX - rect.left) / rect.width) * 100;
    const topPct = ((e.clientY - rect.top) / rect.height) * 100;
    const nextCoords = unprojectFromPercent(leftPct, topPct);
    onCoordinatesChange(nextCoords, true);
    setPermissionNotice(
      "Pin adjusted manually on Peshawar map. Sharing remains strictly under your control."
    );
  };

  const isRevokePending = revokeBusy || Boolean(revokingLocation);

  const handleRevoke = async () => {
    if (isRevokePending) return;
    setGeoError("");
    setPermissionNotice("");
    if (!onRevokeLocation) {
      setPermissionNotice("Location coordinates cleared and location sharing revoked.");
      return;
    }
    setRevokeBusy(true);
    try {
      const result = await onRevokeLocation();
      if (result === false) {
        setPermissionNotice("");
        return;
      }
      setPermissionNotice("Location coordinates cleared and location sharing revoked.");
    } catch {
      setPermissionNotice("");
    } finally {
      setRevokeBusy(false);
    }
  };

  const points: MapPinPoint[] = [];
  if (pickupPoint) points.push(pickupPoint);
  if (coordinates && locationConsentGranted) {
    points.push({
      label: mode === "tracking" ? "Your Delivery / Collection Destination" : "Selected Pin",
      coordinates,
      tone: "patient",
    });
  }
  if (riderPoint) points.push(riderPoint);

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h3 className="text-sm sm:text-base font-extrabold text-[#1E293B]">
            {mode === "tracking"
              ? "Peshawar Active Assignment Map"
              : "Delivery / Sample Collection Location (Permission Required)"}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {mode === "tracking"
              ? "Live rider location is visible only for authorized active assignments and stops automatically once completed or cancelled."
              : "Share your current location explicitly or click on the Peshawar map to place an optional pin. Never tracked continuously without consent."}
          </p>
        </div>

        {assignmentStatusLabel && (
          <span className="inline-flex items-center rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-bold text-[#0F766E] shrink-0">
            {assignmentStatusLabel}
          </span>
        )}
      </div>

      {mode === "picker" && onAddressChange && (
        <div>
          <label
            htmlFor="dm-delivery-address-input"
            className="block text-xs font-bold text-slate-700 mb-1"
          >
            Peshawar Street / House Address
          </label>
          <input
            id="dm-delivery-address-input"
            name="deliveryAddress"
            type="text"
            value={address || ""}
            onChange={(e) => onAddressChange(e.target.value)}
            placeholder="e.g., House 14, Street 6, Sector J-2, Phase 2 Hayatabad, Peshawar"
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs sm:text-sm text-slate-800 focus:border-[#0F766E] focus:outline-none"
          />
        </div>
      )}

      {mode === "picker" && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRequestDeviceLocation}
            disabled={geoLoading || isRevokePending}
            className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2 text-xs font-bold text-white transition disabled:opacity-50 cursor-pointer min-h-[38px]"
          >
            {geoLoading ? "Requesting Permission..." : "Share My Current Location"}
          </button>

          {(coordinates || locationConsentGranted) && (
            <button
              type="button"
              onClick={() => void handleRevoke()}
              disabled={isRevokePending}
              className="inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-4 py-2 text-xs font-bold text-rose-700 transition disabled:opacity-50 cursor-pointer min-h-[38px]"
            >
              {isRevokePending ? "Revoking..." : "Revoke Location Sharing"}
            </button>
          )}
        </div>
      )}

      {geoError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800"
        >
          {geoError}
        </div>
      )}

      {permissionNotice && (
        <div
          role="status"
          className="rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs font-semibold text-[#0F766E]"
        >
          {permissionNotice}
        </div>
      )}

      {trackingStoppedReason && (
        <div className="rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-2.5 text-xs font-semibold text-slate-700">
          Live tracking stopped: {trackingStoppedReason}
        </div>
      )}

      {/* Interactive Peshawar Coordinate Grid Map */}
      <div
        role={mode === "picker" ? "application" : undefined}
        aria-label="Peshawar Service Area Map"
        onClick={handleMapClick}
        className={`@container relative h-60 sm:h-72 w-full overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-teal-50/70 via-slate-50 to-emerald-50/60 select-none ${
          mode === "picker" ? "cursor-crosshair" : ""
        }`}
      >
        {/* Subtle grid */}
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-35"
          style={{
            backgroundImage:
              "linear-gradient(to right, #cbd5e1 1px, transparent 1px), linear-gradient(to bottom, #cbd5e1 1px, transparent 1px)",
            backgroundSize: "36px 36px",
          }}
        />

        {/* Peshawar Locality Landmarks */}
        {PESHAWAR_LANDMARKS.map((landmark) => {
          const pos = projectToPercent({ latitude: landmark.lat, longitude: landmark.lng });
          const labelVisibility = landmark.hideInNarrow
            ? "hidden @md:inline-block"
            : "inline-block";
          return (
            <div
              key={landmark.name}
              style={{ left: `${pos.leftPct}%`, top: `${pos.topPct}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            >
              <div className="relative flex items-center justify-center">
                <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                <span
                  className={`absolute ${landmark.labelClass} ${labelVisibility} rounded bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 shadow-2xs border border-slate-200/70 whitespace-nowrap`}
                >
                  {landmark.name}
                </span>
              </div>
            </div>
          );
        })}

        {/* Active Pins */}
        {points.map((pt) => {
          const pos = projectToPercent(pt.coordinates);
          const colorClass =
            pt.tone === "rider"
              ? "bg-indigo-600 ring-indigo-200"
              : pt.tone === "partner"
                ? "bg-amber-600 ring-amber-200"
                : "bg-[#0F766E] ring-teal-200";
          return (
            <div
              key={`${pt.tone}-${pt.label}`}
              style={{ left: `${pos.leftPct}%`, top: `${pos.topPct}%` }}
              className="absolute -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none"
            >
              <div className="flex flex-col items-center">
                <span
                  className={`h-4 w-4 rounded-full ${colorClass} ring-4 shadow-md border-2 border-white`}
                />
                <span className="mt-1 rounded-md bg-slate-900/90 px-2 py-0.5 text-[10px] font-bold text-white whitespace-nowrap shadow">
                  {pt.label}
                </span>
              </div>
            </div>
          );
        })}

        <div className="absolute bottom-2 left-2 rounded-lg bg-white/90 border border-slate-200 px-2.5 py-1 text-[10px] font-semibold text-slate-600">
          {mode === "picker"
            ? "Click anywhere on map to adjust Peshawar pin"
            : "Peshawar Coverage Zone"}
        </div>
      </div>

      {/* Coordinate Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
        {coordinates && locationConsentGranted ? (
          <>
            <span className="font-semibold text-slate-800">
              Coordinates: {coordinates.latitude.toFixed(5)}, {coordinates.longitude.toFixed(5)}
            </span>
            <span className="text-[11px] font-bold text-[#0F766E]">
              Explicit Consent Active
            </span>
          </>
        ) : (
          <span>No GPS coordinates currently shared.</span>
        )}
      </div>
    </div>
  );
}
