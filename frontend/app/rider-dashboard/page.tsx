"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  getRiderDashboardOverview,
  shareRiderAssignmentLocation,
  updateRiderAssignmentStatus,
  type Coordinates,
  type DeliveryAssignment,
  type DeliveryAssignmentStatus,
  type DeliveryRiderPartner,
} from "@/lib/marketplaceApi";
import { useDeliveryTrackingSocket } from "@/lib/useDeliveryTrackingSocket";
import { LocationPinMap } from "@/components/LocationPinMap";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";
import { ConfirmDialog } from "@/components/ConfirmDialog";

export default function RiderDashboardPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [backendNotice, setBackendNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const [rider, setRider] = useState<DeliveryRiderPartner | null>(null);
  const [activeAssignments, setActiveAssignments] = useState<DeliveryAssignment[]>([]);
  const [history, setHistory] = useState<DeliveryAssignment[]>([]);
  const [activeTab, setActiveTab] = useState<"active" | "history" | "profile">("active");

  const [sharingAssignmentId, setSharingAssignmentId] = useState<number | null>(null);
  const [updatingAssignmentId, setUpdatingAssignmentId] = useState<number | null>(null);
  const [confirmCompletionTarget, setConfirmCompletionTarget] =
    useState<DeliveryAssignment | null>(null);
  const [confirmCompletionError, setConfirmCompletionError] = useState("");
  const [riderCoords, setRiderCoords] = useState<Coordinates | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const sharingAssignmentIdRef = useRef<number | null>(null);
  const gpsSessionSeqRef = useRef(0);
  const pollEpochRef = useRef(0);
  const refreshingRef = useRef(false);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const socketRefreshAbortRef = useRef<AbortController | null>(null);

  const stopGpsWatch = useCallback((targetAssignmentId?: number) => {
    if (
      targetAssignmentId !== undefined &&
      sharingAssignmentIdRef.current !== targetAssignmentId
    ) {
      return;
    }
    gpsSessionSeqRef.current += 1;
    if (
      watchIdRef.current !== null &&
      typeof navigator !== "undefined" &&
      "geolocation" in navigator
    ) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    sharingAssignmentIdRef.current = null;
    setSharingAssignmentId(null);
    setRiderCoords(null);
  }, []);

  useEffect(() => {
    return () => {
      stopGpsWatch();
    };
  }, [stopGpsWatch]);

  const activeIds = activeAssignments
    .filter((a) => a.status !== "completed" && a.status !== "cancelled")
    .map((a) => a.id);

  const triggerSocketAssignmentRefresh = useCallback(() => {
    socketRefreshAbortRef.current?.abort();
    const controller = new AbortController();
    socketRefreshAbortRef.current = controller;
    const capturedEpoch = ++pollEpochRef.current;
    const capturedWatchSession = gpsSessionSeqRef.current;

    void getRiderDashboardOverview(controller.signal).then((res) => {
      if (
        controller.signal.aborted ||
        capturedEpoch < pollEpochRef.current ||
        !res.ok
      ) {
        return;
      }
      const nextActive = res.data.active_assignments || [];
      setRider(res.data.rider || null);
      setActiveAssignments(nextActive);
      setHistory(res.data.history || []);

      const currentSharedId = sharingAssignmentIdRef.current;
      if (
        currentSharedId !== null &&
        capturedWatchSession === gpsSessionSeqRef.current &&
        !nextActive.some(
          (a) =>
            a.id === currentSharedId &&
            a.status !== "completed" &&
            a.status !== "cancelled"
        )
      ) {
        stopGpsWatch(currentSharedId);
      }
    });
  }, [stopGpsWatch]);

  const { socketStatus } = useDeliveryTrackingSocket({
    activeAssignmentIds: activeIds,
    enabled: authorized,
    onLocationUpdate: (evt) => {
      setActiveAssignments((prev) =>
        prev.map((a) =>
          a.id === evt.assignmentId
            ? {
                ...a,
                rider_latitude: evt.latitude,
                rider_longitude: evt.longitude,
                rider_location_updated_at: evt.updated_at,
              }
            : a
        )
      );
    },
    onStatusUpdate: (evt) => {
      if (evt.rider_reassigned) {
        stopGpsWatch(evt.assignmentId);
        setActiveAssignments((prev) =>
          prev.map((a) =>
            a.id === evt.assignmentId
              ? {
                  ...a,
                  status: evt.status as DeliveryAssignmentStatus,
                  rider_latitude: null,
                  rider_longitude: null,
                  rider_location_updated_at: null,
                }
              : a
          )
        );
        setStatusMessage("Assignment list refreshed after dispatch update.");
        triggerSocketAssignmentRefresh();
        return;
      }
      setActiveAssignments((prev) =>
        prev.map((a) =>
          a.id === evt.assignmentId
            ? { ...a, status: evt.status as DeliveryAssignmentStatus }
            : a
        )
      );
    },
    onTrackingStopped: (evt) => {
      stopGpsWatch(evt.assignmentId);
      setActiveAssignments((prev) =>
        evt.rider_reassigned
          ? prev.filter((a) => a.id !== evt.assignmentId)
          : prev.map((a) =>
              a.id === evt.assignmentId
                ? {
                    ...a,
                    status: (evt.status as DeliveryAssignmentStatus) || "cancelled",
                    patient_location_shared: false,
                    destination_latitude: null,
                    destination_longitude: null,
                    rider_latitude: null,
                    rider_longitude: null,
                  }
                : a
            )
      );
      if (evt.rider_reassigned) {
        setStatusMessage("Assignment removed after partner reassignment.");
        triggerSocketAssignmentRefresh();
      }
    },
    onConsentRevoked: (evt) => {
      setActiveAssignments((prev) =>
        prev.map((a) =>
          a.id === evt.assignmentId
            ? {
                ...a,
                patient_location_shared: false,
                destination_latitude: null,
                destination_longitude: null,
              }
            : a
        )
      );
    },
  });

  const loadDashboard = useCallback(
    async ({
      signal,
      silent = false,
      force = false,
    }: { signal?: AbortSignal; silent?: boolean; force?: boolean } = {}) => {
      if (silent && refreshingRef.current && !force) {
        return;
      }

      refreshAbortRef.current?.abort();
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const forwardAbort = () => controller.abort();
      signal?.addEventListener("abort", forwardAbort, { once: true });

      const requestEpoch = ++pollEpochRef.current;
      const capturedWatchSession = gpsSessionSeqRef.current;

      if (silent) {
        refreshingRef.current = true;
        setRefreshing(true);
      } else {
        setLoading(true);
        setBackendNotice("");
        setErrorMsg("");
      }

      const res = await getRiderDashboardOverview(controller.signal);
      signal?.removeEventListener("abort", forwardAbort);

      if (controller.signal.aborted || requestEpoch < pollEpochRef.current) {
        if (requestEpoch >= pollEpochRef.current) {
          refreshingRef.current = false;
          setRefreshing(false);
          if (!silent) setLoading(false);
        }
        return;
      }

      refreshingRef.current = false;
      setRefreshing(false);
      if (!silent) {
        setLoading(false);
      }

      if (!res.ok) {
        if (res.unauthorized) {
          router.push("/login?redirect=/rider-dashboard");
          return;
        }
        if (res.backendPending) {
          setBackendNotice(res.message);
          return;
        }
        setErrorMsg(res.message);
        return;
      }

      const nextActive = res.data.active_assignments || [];
      setRider(res.data.rider || null);
      setActiveAssignments(nextActive);
      setHistory(res.data.history || []);

      const activeSharedId = sharingAssignmentIdRef.current;
      if (
        activeSharedId !== null &&
        capturedWatchSession === gpsSessionSeqRef.current &&
        !nextActive.some(
          (a) =>
            a.id === activeSharedId &&
            a.status !== "completed" &&
            a.status !== "cancelled"
        )
      ) {
        stopGpsWatch(activeSharedId);
      }
    },
    [router, stopGpsWatch]
  );

  useEffect(() => {
    return () => {
      refreshAbortRef.current?.abort();
      socketRefreshAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!authorized) return;
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void loadDashboard({ silent: true });
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [authorized, loadDashboard]);

  // REST polling fallback if tracking socket is disconnected
  useEffect(() => {
    if (!authorized || socketStatus === "connected") {
      return;
    }
    let cancelled = false;
    let inFlightController: AbortController | null = null;

    const interval = setInterval(() => {
      inFlightController?.abort();
      const controller = new AbortController();
      inFlightController = controller;
      const capturedEpoch = ++pollEpochRef.current;
      const capturedWatchSession = gpsSessionSeqRef.current;

      void getRiderDashboardOverview(controller.signal).then((res) => {
        if (
          cancelled ||
          controller.signal.aborted ||
          capturedEpoch < pollEpochRef.current ||
          !res.ok
        ) {
          return;
        }
        const nextActive = res.data.active_assignments || [];
        setRider(res.data.rider || null);
        setActiveAssignments(nextActive);
        setHistory(res.data.history || []);

        const currentSharedId = sharingAssignmentIdRef.current;
        if (
          currentSharedId !== null &&
          capturedWatchSession === gpsSessionSeqRef.current &&
          !nextActive.some(
            (a) =>
              a.id === currentSharedId &&
              a.status !== "completed" &&
              a.status !== "cancelled"
          )
        ) {
          stopGpsWatch(currentSharedId);
        }
      });
    }, 15000);

    return () => {
      cancelled = true;
      inFlightController?.abort();
      clearInterval(interval);
    };
  }, [authorized, socketStatus, stopGpsWatch]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      const rawUser =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;
      if (!token || !rawUser) {
        router.push("/login?redirect=/rider-dashboard");
        return;
      }
      try {
        const parsed = JSON.parse(rawUser) as { role?: string };
        if (String(parsed.role || "").toLowerCase() !== "rider") {
          setAuthorized(false);
          setLoading(false);
          return;
        }
        setAuthorized(true);
        void loadDashboard({ signal: controller.signal });
      } catch {
        router.push("/login");
      }
    });
    return () => controller.abort();
  }, [loadDashboard, router]);

  const handleStatusChange = async (
    assignmentId: number,
    status: DeliveryAssignmentStatus
  ): Promise<{ ok: boolean; message?: string }> => {
    if (updatingAssignmentId !== null) {
      return { ok: false, message: "Another status update is already in progress." };
    }
    setErrorMsg("");
    setStatusMessage("");
    setUpdatingAssignmentId(assignmentId);
    const res = await updateRiderAssignmentStatus(assignmentId, status);
    setUpdatingAssignmentId(null);
    if (!res.ok) {
      setErrorMsg(res.message);
      return { ok: false, message: res.message };
    }
    if (status === "completed" || status === "cancelled") {
      stopGpsWatch(assignmentId);
    }
    pollEpochRef.current += 1;
    setStatusMessage(res.data.message || `Assignment updated to ${status}.`);
    void loadDashboard({ silent: true, force: true });
    return { ok: true };
  };

  const handleConfirmCompleteAssignment = async () => {
    if (!confirmCompletionTarget || updatingAssignmentId !== null) return;
    setConfirmCompletionError("");
    const result = await handleStatusChange(confirmCompletionTarget.id, "completed");
    if (!result.ok) {
      setConfirmCompletionError(result.message || "Unable to mark assignment completed.");
      return;
    }
    setConfirmCompletionTarget(null);
  };

  const handleToggleLiveSharing = (assignment: DeliveryAssignment) => {
    setErrorMsg("");
    setStatusMessage("");

    if (sharingAssignmentIdRef.current === assignment.id) {
      stopGpsWatch(assignment.id);
      setStatusMessage("Live GPS sharing stopped.");
      return;
    }

    if (
      assignment.status === "completed" ||
      assignment.status === "cancelled"
    ) {
      setErrorMsg("Live location sharing is only allowed during active assignments.");
      return;
    }

    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setErrorMsg("Browser geolocation is unavailable on this device.");
      return;
    }

    pollEpochRef.current += 1;
    stopGpsWatch();
    const sessionSeq = gpsSessionSeqRef.current;
    sharingAssignmentIdRef.current = assignment.id;
    setSharingAssignmentId(assignment.id);

    watchIdRef.current = navigator.geolocation.watchPosition(
      async (pos) => {
        if (gpsSessionSeqRef.current !== sessionSeq) return;
        const coords: Coordinates = {
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
        };
        setRiderCoords(coords);
        const res = await shareRiderAssignmentLocation(assignment.id, coords);
        if (gpsSessionSeqRef.current !== sessionSeq) return;
        if (!res.ok) {
          stopGpsWatch(assignment.id);
          setErrorMsg(res.message);
        }
      },
      () => {
        if (gpsSessionSeqRef.current !== sessionSeq) return;
        stopGpsWatch(assignment.id);
        setErrorMsg("Unable to access rider GPS location or permission was denied.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  };

  const isRiderApproved = rider?.verification_status === "approved";

  if (!loading && !authorized) {
    return (
      <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B]">
        <MarketplaceNavbar />
        <div className="max-w-xl mx-auto px-4 py-12">
          <div className="rounded-3xl border border-amber-200 bg-white p-8 text-center space-y-4">
            <h1 className="text-xl font-black text-slate-900">Delivery Partner Account Required</h1>
            <p className="text-xs sm:text-sm text-slate-600">
              Sign in with an approved delivery rider or laboratory collector account, or register to join Doctor Markaz logistics in Peshawar.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link href="/rider/register" className="rounded-xl bg-[#0F766E] px-4 py-2.5 text-xs font-bold text-white">
                Register as Rider
              </Link>
              <Link href="/login" className="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700">
                Sign In
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      <MarketplaceNavbar />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <section className="rounded-3xl bg-gradient-to-br from-[#0F766E] to-[#115E59] p-6 sm:p-8 text-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-teal-100">
              Doctor Markaz Delivery &amp; Sample Collection Partner
            </p>
            <h1 className="text-2xl sm:text-3xl font-black mt-1">
              {rider?.full_name || "Delivery Partner Dashboard"}
            </h1>
            <p className="text-xs sm:text-sm text-teal-100 mt-1">
              Patient coordinates are restricted to authorized active assignments and live GPS sharing stops automatically when completed or cancelled.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="inline-flex rounded-full bg-white/15 border border-white/30 px-3.5 py-1.5 text-xs font-bold uppercase">
              Verification: {loading ? "Loading..." : rider?.verification_status || "Pending"}
            </span>
            <span className="inline-flex rounded-full bg-white/10 border border-white/25 px-3 py-1.5 text-[11px] font-bold">
              {socketStatus === "connected"
                ? "Tracking Channel: Live"
                : activeIds.length > 0
                  ? "Tracking Channel: REST Mode"
                  : "Tracking Channel: Standby"}
            </span>
          </div>
        </section>

        {loading && (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
            <p className="text-xs font-semibold text-slate-600">Loading delivery partner dashboard...</p>
          </div>
        )}

        {rider && rider.verification_status !== "approved" && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-xs sm:text-sm font-semibold text-amber-900 space-y-1">
            <p>
              Admin verification is currently <strong>{rider.verification_status}</strong>. Accepting assignments or sharing GPS tracking unlocks once Doctor Markaz Admin approves your account.
            </p>
            {rider.verification_reason && (
              <p className="text-xs text-amber-800">
                <strong>Admin Reason:</strong> {rider.verification_reason}
              </p>
            )}
          </div>
        )}

        {backendNotice && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-xs sm:text-sm text-amber-950 space-y-1">
            <p className="font-extrabold">Rider Dashboard Backend Endpoints Pending</p>
            <p>{backendNotice}</p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
            {errorMsg}
          </div>
        )}

        {statusMessage && (
          <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800">
            {statusMessage}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between border-b border-slate-200 gap-4">
          <div className="flex flex-wrap gap-4">
            <button
              type="button"
              onClick={() => setActiveTab("active")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "active"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Active Assignments ({activeAssignments.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("history")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "history"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Completed History ({history.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("profile")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "profile"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Rider Profile
            </button>
          </div>

          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadDashboard({ silent: true })}
            className="mb-2 inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            {refreshing && (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-[#0F766E]" />
            )}
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>

        {!loading && activeTab === "active" && (
          <div className="space-y-4">
            {activeAssignments.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <p className="text-base font-bold text-slate-800">No active assignments</p>
                <p className="text-xs text-slate-500 mt-1">
                  Assigned pharmacy deliveries and laboratory sample collections will appear here once dispatched.
                </p>
              </div>
            ) : (
              activeAssignments.map((assignment) => {
                const isSharing = sharingAssignmentId === assignment.id;
                const isFinished =
                  assignment.status === "completed" || assignment.status === "cancelled";
                const canSeePatientPin =
                  !isFinished &&
                  assignment.patient_location_shared &&
                  assignment.destination_latitude != null &&
                  assignment.destination_longitude != null;

                return (
                  <article
                    key={assignment.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-extrabold text-slate-900">
                          {assignment.reference_code} •{" "}
                          {assignment.assignment_type === "pharmacy_delivery"
                            ? "Pharmacy Delivery"
                            : "Lab Sample Collection"}
                        </h2>
                        <p className="text-xs text-slate-600">
                          Pickup: {assignment.partner_name} ({assignment.pickup_address})
                        </p>
                        {!isFinished && assignment.destination_address && (
                          <p className="text-xs text-slate-700 mt-0.5">
                            Destination: {assignment.destination_address}
                          </p>
                        )}
                      </div>
                      <span className="rounded-full bg-teal-50 border border-teal-200 px-3 py-1 text-xs font-bold text-[#0F766E] uppercase">
                        {assignment.status.replace(/_/g, " ")}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {assignment.status === "pending_acceptance" && (
                        <button
                          type="button"
                          disabled={!isRiderApproved || updatingAssignmentId !== null}
                          onClick={() => void handleStatusChange(assignment.id, "accepted")}
                          className="rounded-lg bg-[#0F766E] px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                        >
                          {updatingAssignmentId === assignment.id ? "Updating..." : "Accept Assignment"}
                        </button>
                      )}
                      {assignment.status === "accepted" && (
                        <button
                          type="button"
                          disabled={!isRiderApproved || updatingAssignmentId !== null}
                          onClick={() => void handleStatusChange(assignment.id, "picking_up")}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Mark Picking Up
                        </button>
                      )}
                      {(assignment.status === "accepted" ||
                        assignment.status === "picking_up") && (
                        <button
                          type="button"
                          disabled={!isRiderApproved || updatingAssignmentId !== null}
                          onClick={() => void handleStatusChange(assignment.id, "in_transit")}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Mark In Transit
                        </button>
                      )}
                      {(assignment.status === "accepted" ||
                        assignment.status === "picking_up" ||
                        assignment.status === "in_transit") && (
                        <button
                          type="button"
                          disabled={!isRiderApproved || updatingAssignmentId !== null}
                          onClick={() => void handleStatusChange(assignment.id, "arrived")}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Mark Arrived
                        </button>
                      )}
                      {assignment.status !== "pending_acceptance" && !isFinished && (
                        <button
                          type="button"
                          disabled={!isRiderApproved || updatingAssignmentId !== null}
                          onClick={() => {
                            setConfirmCompletionError("");
                            setConfirmCompletionTarget(assignment);
                          }}
                          className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 cursor-pointer disabled:opacity-50"
                        >
                          Mark Completed
                        </button>
                      )}
                      {!isFinished && (
                        <button
                          type="button"
                          disabled={!isRiderApproved || updatingAssignmentId === assignment.id}
                          onClick={() => handleToggleLiveSharing(assignment)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer disabled:opacity-50 ${
                            isSharing
                              ? "bg-rose-600 text-white"
                              : "border border-indigo-300 bg-indigo-50 text-indigo-800"
                          }`}
                        >
                          {isSharing ? "Stop Live GPS Sharing" : "Share Live GPS Location"}
                        </button>
                      )}
                    </div>

                    <LocationPinMap
                      mode="tracking"
                      coordinates={
                        canSeePatientPin
                          ? {
                              latitude: assignment.destination_latitude as number,
                              longitude: assignment.destination_longitude as number,
                            }
                          : null
                      }
                      locationConsentGranted={canSeePatientPin}
                      pickupPoint={
                        assignment.pickup_latitude && assignment.pickup_longitude
                          ? {
                              label: `Pickup: ${assignment.partner_name}`,
                              coordinates: {
                                latitude: assignment.pickup_latitude,
                                longitude: assignment.pickup_longitude,
                              },
                              tone: "partner",
                            }
                          : null
                      }
                      riderPoint={
                        isSharing && riderCoords
                          ? {
                              label: "Your Live GPS",
                              coordinates: riderCoords,
                              tone: "rider",
                            }
                          : null
                      }
                      assignmentStatusLabel={assignment.status.replace(/_/g, " ").toUpperCase()}
                      trackingStoppedReason={
                        isFinished ? "Assignment finalized." : null
                      }
                    />
                  </article>
                );
              })
            )}
          </div>
        )}

        {!loading && activeTab === "history" && (
          <div className="space-y-3">
            {history.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <p className="text-base font-bold text-slate-800">No completed history yet</p>
              </div>
            ) : (
              history.map((item) => (
                <article
                  key={item.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 break-words">
                      {item.reference_code} • {item.partner_name}
                    </p>
                    <p className="text-slate-500">
                      {item.assignment_type === "pharmacy_delivery"
                        ? "Pharmacy Delivery"
                        : "Lab Sample Collection"}{" "}
                      • Status: <span className="uppercase font-semibold">{item.status}</span>
                    </p>
                  </div>
                </article>
              ))
            )}
          </div>
        )}

        {!loading && activeTab === "profile" && (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-xs sm:text-sm space-y-2">
            <h2 className="text-base font-extrabold text-slate-900">Partner Details</h2>
            {rider ? (
              <>
                <p><strong>Name:</strong> {rider.full_name}</p>
                <p><strong>Phone:</strong> {rider.phone}</p>
                <p><strong>Vehicle:</strong> {rider.vehicle_type} {rider.vehicle_plate ? `(${rider.vehicle_plate})` : ""}</p>
                <p><strong>Service Scope:</strong> {rider.service_type}</p>
                <p><strong>Primary Zone:</strong> {rider.primary_area_name || "Peshawar"}</p>
              </>
            ) : (
              <p className="text-slate-500">Profile details will load once the rider backend endpoint is connected.</p>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(confirmCompletionTarget)}
        title={
          confirmCompletionTarget
            ? `Mark ${confirmCompletionTarget.reference_code} Completed?`
            : "Confirm Completion"
        }
        message={
          confirmCompletionTarget
            ? `Confirm marking assignment ${confirmCompletionTarget.reference_code} (${confirmCompletionTarget.partner_name}) as completed? Live GPS sharing will stop immediately.`
            : ""
        }
        confirmLabel="Mark Completed"
        loadingLabel="Completing..."
        variant="warning"
        loading={
          confirmCompletionTarget ? updatingAssignmentId === confirmCompletionTarget.id : false
        }
        error={confirmCompletionError}
        onConfirm={handleConfirmCompleteAssignment}
        onCancel={() => {
          if (updatingAssignmentId !== null) return;
          setConfirmCompletionError("");
          setConfirmCompletionTarget(null);
        }}
      />
    </main>
  );
}
