"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatCurrencyPkr, formatDate } from "@/lib/api";
import {
  fetchAuthenticatedPrivateFileBlob,
  formatFileSize,
  formatPktDateTime,
  listPatientMedicalRecords,
  listPatientPrescriptions,
  type MedicalRecord,
  type Prescription,
} from "@/lib/clinicalApi";
import {
  cancelPatientLabBooking,
  cancelPatientPharmacyOrder,
  getPatientDeliveryLocation,
  listPatientActiveTracking,
  listPatientLabBookings,
  listPatientPharmacyOrders,
  revokePatientLocationSharing,
  savePatientDeliveryLocation,
  type Coordinates,
  type DeliveryAssignment,
  type LaboratoryBooking,
  type PharmacyOrder,
} from "@/lib/marketplaceApi";
import { useDeliveryTrackingSocket } from "@/lib/useDeliveryTrackingSocket";
import { ConfirmDialog } from "./ConfirmDialog";
import { LocationPinMap } from "./LocationPinMap";
import { MarketplaceComplaintSection } from "./MarketplaceComplaintSection";
import {
  PrivateDocumentPreviewModal,
  type PrivatePreviewState,
} from "./PrivateDocumentPreviewModal";

export type PatientMarketplaceTab =
  | "my-medicines"
  | "my-lab-tests"
  | "my-orders"
  | "sample-collection"
  | "delivery-tracking"
  | "lab-reports";

export function PatientMarketplaceSection({
  tab,
  onUnauthorized,
}: {
  tab: PatientMarketplaceTab;
  onUnauthorized: (reason?: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [labReports, setLabReports] = useState<MedicalRecord[]>([]);
  const [orders, setOrders] = useState<PharmacyOrder[]>([]);
  const [labBookings, setLabBookings] = useState<LaboratoryBooking[]>([]);
  const [trackingAssignments, setTrackingAssignments] = useState<DeliveryAssignment[]>([]);

  const [errorMsg, setErrorMsg] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [backendNotice, setBackendNotice] = useState("");
  const [cancellingOrderId, setCancellingOrderId] = useState<number | null>(null);
  const [cancellingBookingId, setCancellingBookingId] = useState<number | null>(null);
  const [pendingCancelTarget, setPendingCancelTarget] = useState<{
    kind: "order" | "booking";
    id: number;
    label: string;
  } | null>(null);
  const [cancelConfirmError, setCancelConfirmError] = useState("");

  // Patient consented delivery location state
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryCoords, setDeliveryCoords] = useState<Coordinates | null>(null);
  const [locationConsent, setLocationConsent] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  const [locationNotice, setLocationNotice] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);

  // Lab report private preview
  const [previewState, setPreviewState] = useState<PrivatePreviewState | null>(null);
  const [fileLoadingId, setFileLoadingId] = useState<number | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const trackingPollEpochRef = useRef(0);
  const trackingPollAbortRef = useRef<AbortController | null>(null);

  const revokePreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokePreviewUrl();
    };
  }, [revokePreviewUrl]);

  const loadTabContent = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
        setErrorMsg("");
        setBackendNotice("");
      }

      if (tab === "my-medicines" || tab === "my-lab-tests") {
        const res = await listPatientPrescriptions({
          familyMemberScope: "all",
          limit: 50,
          offset: 0,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setErrorMsg(res.message);
          return;
        }
        setPrescriptions(res.data.prescriptions || []);
        return;
      }

      if (tab === "lab-reports") {
        const res = await listPatientMedicalRecords({
          familyMemberScope: "all",
          recordType: "lab_report",
          limit: 50,
          offset: 0,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setErrorMsg(res.message);
          return;
        }
        setLabReports(res.data.records || []);
        return;
      }

      if (tab === "my-orders") {
        const res = await listPatientPharmacyOrders(controller.signal);
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          if (res.backendPending) {
            setBackendNotice(res.message);
            setOrders([]);
            return;
          }
          setErrorMsg(res.message);
          return;
        }
        setOrders(res.data.orders || []);
        return;
      }

      if (tab === "sample-collection") {
        const res = await listPatientLabBookings(controller.signal);
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          if (res.backendPending) {
            setBackendNotice(res.message);
            setLabBookings([]);
            return;
          }
          setErrorMsg(res.message);
          return;
        }
        setLabBookings(res.data.bookings || []);
        return;
      }

      if (tab === "delivery-tracking") {
        trackingPollEpochRef.current += 1;
        const [trackRes, prefRes] = await Promise.all([
          listPatientActiveTracking(controller.signal),
          getPatientDeliveryLocation(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);

        if (prefRes.ok && prefRes.data.preference) {
          const pref = prefRes.data.preference;
          setDeliveryAddress(pref.address || "");
          if (pref.consent_granted && pref.latitude !== null && pref.longitude !== null) {
            setDeliveryCoords({ latitude: pref.latitude, longitude: pref.longitude });
            setLocationConsent(true);
          } else {
            setDeliveryCoords(null);
            setLocationConsent(false);
          }
        }

        if (!trackRes.ok) {
          if (trackRes.unauthorized) {
            onUnauthorized(trackRes.message);
            return;
          }
          if (trackRes.backendPending) {
            setBackendNotice(trackRes.message);
            setTrackingAssignments([]);
            return;
          }
          setErrorMsg(trackRes.message);
          return;
        }
        setTrackingAssignments(trackRes.data.assignments || []);
      }
    },
    [tab, onUnauthorized]
  );

  useEffect(() => {
    void Promise.resolve().then(() => loadTabContent());
    return () => {
      abortRef.current?.abort();
    };
  }, [loadTabContent]);

  const activeTrackingIds = trackingAssignments
    .filter((a) => a.status !== "completed" && a.status !== "cancelled")
    .map((a) => a.id);

  const { socketStatus } = useDeliveryTrackingSocket({
    activeAssignmentIds: activeTrackingIds,
    enabled: tab === "delivery-tracking",
    onLocationUpdate: (evt) => {
      trackingPollEpochRef.current += 1;
      setTrackingAssignments((prev) =>
        prev.map((a) =>
          a.id === evt.assignmentId &&
          a.status !== "completed" &&
          a.status !== "cancelled"
            ? {
                ...a,
                rider_latitude: evt.latitude,
                rider_longitude: evt.longitude,
                rider_location_updated_at: evt.updated_at || new Date().toISOString(),
              }
            : a
        )
      );
    },
    onStatusUpdate: (evt) => {
      trackingPollEpochRef.current += 1;
      setTrackingAssignments((prev) =>
        prev.map((a) =>
          a.id === evt.assignmentId
            ? {
                ...a,
                status: evt.status as DeliveryAssignment["status"],
                ...(evt.rider_reassigned
                  ? {
                      rider_latitude: null,
                      rider_longitude: null,
                      rider_location_updated_at: null,
                      ...(typeof evt.patient_location_shared === "boolean"
                        ? {
                            patient_location_shared: evt.patient_location_shared,
                            destination_latitude: evt.patient_location_shared
                              ? evt.destination_latitude ?? null
                              : null,
                            destination_longitude: evt.patient_location_shared
                              ? evt.destination_longitude ?? null
                              : null,
                          }
                        : {}),
                    }
                  : {}),
              }
            : a
        )
      );
      if (evt.rider_reassigned) {
        const refreshEpoch = ++trackingPollEpochRef.current;
        void listPatientActiveTracking().then((res) => {
          if (refreshEpoch < trackingPollEpochRef.current) return;
          if (res.ok && res.data.assignments) {
            setTrackingAssignments(res.data.assignments);
          }
        });
      }
    },
    onTrackingStopped: (evt) => {
      trackingPollEpochRef.current += 1;
      setTrackingAssignments((prev) =>
        prev.map((a) =>
          a.id === evt.assignmentId
            ? {
                ...a,
                status: (evt.status as DeliveryAssignment["status"]) || "completed",
                patient_location_shared: false,
                destination_latitude: null,
                destination_longitude: null,
                rider_latitude: null,
                rider_longitude: null,
              }
            : a
        )
      );
    },
    onConsentRevoked: (evt) => {
      trackingPollEpochRef.current += 1;
      setTrackingAssignments((prev) =>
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

  const hasActiveTracking = activeTrackingIds.length > 0;

  // REST polling fallback only while viewing active delivery tracking and Socket.IO is not connected
  useEffect(() => {
    if (tab !== "delivery-tracking" || !hasActiveTracking || socketStatus === "connected") {
      trackingPollAbortRef.current?.abort();
      return;
    }

    let cancelled = false;
    const interval = setInterval(() => {
      trackingPollAbortRef.current?.abort();
      const controller = new AbortController();
      trackingPollAbortRef.current = controller;
      const capturedEpoch = ++trackingPollEpochRef.current;

      void listPatientActiveTracking(controller.signal).then((res) => {
        if (
          cancelled ||
          controller.signal.aborted ||
          capturedEpoch < trackingPollEpochRef.current ||
          !res.ok ||
          !res.data.assignments
        ) {
          return;
        }
        setTrackingAssignments(res.data.assignments);
      });
    }, 15000);

    return () => {
      cancelled = true;
      trackingPollAbortRef.current?.abort();
      clearInterval(interval);
    };
  }, [tab, hasActiveTracking, socketStatus]);

  const handleOpenLabRecordById = async (recordId: number, filename?: string) => {
    setFileLoadingId(recordId);
    setErrorMsg("");
    const res = await fetchAuthenticatedPrivateFileBlob(
      `/api/patient/medical-records/${recordId}/file`
    );
    setFileLoadingId(null);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setErrorMsg(res.message);
      return;
    }
    revokePreviewUrl();
    const objectUrl = URL.createObjectURL(res.blob);
    previewUrlRef.current = objectUrl;
    setPreviewState({
      mimeType: res.contentType,
      objectUrl,
      filename: res.filename || filename || `lab-report-${recordId}`,
    });
  };

  const handleOpenLabFile = async (record: MedicalRecord) => {
    await handleOpenLabRecordById(record.id, record.original_filename || undefined);
  };

  const handleSaveLocationPreference = async () => {
    if (savingLocation) return;
    if (!deliveryAddress.trim() && !deliveryCoords) {
      setLocationNotice({
        tone: "error",
        text: "Enter a Peshawar delivery address or place a map pin first.",
      });
      return;
    }
    setSavingLocation(true);
    setLocationNotice(null);
    trackingPollEpochRef.current += 1;
    const prevCoords = deliveryCoords;
    const res = await savePatientDeliveryLocation({
      address: deliveryAddress.trim(),
      latitude: locationConsent && prevCoords ? prevCoords.latitude : null,
      longitude: locationConsent && prevCoords ? prevCoords.longitude : null,
      consent_granted: locationConsent,
    });
    setSavingLocation(false);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setLocationNotice({ tone: "error", text: res.message });
      return;
    }
    if (!locationConsent) {
      setDeliveryCoords(null);
      setTrackingAssignments((prev) =>
        prev.map((a) =>
          a.status !== "completed" && a.status !== "cancelled"
            ? {
                ...a,
                patient_location_shared: false,
                destination_latitude: null,
                destination_longitude: null,
              }
            : a
        )
      );
      await loadTabContent();
    }
    setLocationNotice({
      tone: "success",
      text: res.data.message || "Delivery location preferences saved.",
    });
  };

  const handleRevokeLocation = async (): Promise<boolean> => {
    if (savingLocation) return false;
    const prevCoords = deliveryCoords;
    const prevConsent = locationConsent;
    setSavingLocation(true);
    setLocationNotice(null);
    trackingPollEpochRef.current += 1;

    const res = await revokePatientLocationSharing();
    setSavingLocation(false);
    if (!res.ok) {
      setDeliveryCoords(prevCoords);
      setLocationConsent(prevConsent);
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return false;
      }
      setLocationNotice({
        tone: "error",
        text:
          res.message || "Failed to revoke location sharing. Previous location settings preserved.",
      });
      return false;
    }

    setDeliveryCoords(null);
    setLocationConsent(false);
    setTrackingAssignments((prev) =>
      prev.map((a) =>
        a.status !== "completed" && a.status !== "cancelled"
          ? {
              ...a,
              patient_location_shared: false,
              destination_latitude: null,
              destination_longitude: null,
            }
          : a
      )
    );
    setLocationNotice({
      tone: "success",
      text: "Location sharing revoked and active coordinates cleared.",
    });
    await loadTabContent();
    return true;
  };

  const handleCancelOrder = async (orderId: number): Promise<{ ok: boolean; message?: string }> => {
    setErrorMsg("");
    setStatusMsg("");
    setCancellingOrderId(orderId);
    const res = await cancelPatientPharmacyOrder(orderId);
    setCancellingOrderId(null);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return { ok: false, message: res.message };
      }
      setErrorMsg(res.message);
      return { ok: false, message: res.message };
    }
    setStatusMsg(res.data.message || "Pharmacy order cancelled.");
    void loadTabContent({ silent: true });
    return { ok: true };
  };

  const handleCancelBooking = async (bookingId: number): Promise<{ ok: boolean; message?: string }> => {
    setErrorMsg("");
    setStatusMsg("");
    setCancellingBookingId(bookingId);
    const res = await cancelPatientLabBooking(bookingId);
    setCancellingBookingId(null);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return { ok: false, message: res.message };
      }
      setErrorMsg(res.message);
      return { ok: false, message: res.message };
    }
    setStatusMsg(res.data.message || "Laboratory booking cancelled.");
    void loadTabContent({ silent: true });
    return { ok: true };
  };

  const handleConfirmCancelTarget = async () => {
    if (!pendingCancelTarget) return;
    setCancelConfirmError("");
    const result =
      pendingCancelTarget.kind === "order"
        ? await handleCancelOrder(pendingCancelTarget.id)
        : await handleCancelBooking(pendingCancelTarget.id);
    if (!result.ok) {
      setCancelConfirmError(result.message || "Unable to cancel record.");
      return;
    }
    setPendingCancelTarget(null);
  };

  const activePrescriptions = prescriptions.filter((rx) => rx.status !== "voided");

  return (
    <section className="space-y-5">
      {errorMsg && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800 flex items-center justify-between gap-3"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadTabContent()}
            className="rounded-lg bg-rose-700 hover:bg-rose-800 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {statusMsg && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800"
        >
          {statusMsg}
        </div>
      )}

      {backendNotice && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-xs sm:text-sm text-amber-900 space-y-1">
          <p className="font-bold">Backend Marketplace Integration Required</p>
          <p>{backendNotice}</p>
        </div>
      )}

      {loading && (
        <div className="rounded-3xl border border-slate-200/80 bg-white p-10 text-center">
          <div className="mx-auto mb-3 h-9 w-9 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
          <p className="text-xs sm:text-sm font-semibold text-slate-600">Loading section...</p>
        </div>
      )}

      {/* 1. MY MEDICINES */}
      {!loading && tab === "my-medicines" && (
        <div className="space-y-4">
          <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
                My Prescribed Medicines
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Active doctor-prescribed medicines in read-only view. Compare prices across approved Peshawar pharmacies before ordering.
              </p>
            </div>
            <Link
              href="/pharmacies"
              className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white min-h-[42px] shrink-0"
            >
              Open Pharmacy Marketplace →
            </Link>
          </div>

          {activePrescriptions.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
              <p className="text-base font-bold text-slate-800">No active prescribed medicines</p>
              <p className="text-xs sm:text-sm text-slate-500">
                Medicines from issued doctor prescriptions appear here automatically. You can also browse approved pharmacies directly.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {activePrescriptions.flatMap((rx) =>
                (rx.items || []).map((item, idx) => (
                  <article
                    key={`med-${rx.id}-${idx}`}
                    className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-2 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                          {item.medicine_name}
                          {item.strength ? ` • ${item.strength}` : ""}
                        </h3>
                        <p className="text-xs font-semibold text-[#0F766E]">
                          Prescribed by {rx.doctor_name_snapshot} • Rx #{rx.id}
                        </p>
                      </div>
                      <span className="rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[10px] font-bold text-[#0F766E]">
                        Immutable Rx
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 border border-slate-200/80 p-2.5 text-xs">
                      <div>
                        <span className="text-[10px] uppercase text-slate-500 font-bold block">Dosage</span>
                        <span className="font-bold text-slate-800">{item.dosage}</span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase text-slate-500 font-bold block">Frequency</span>
                        <span className="font-bold text-slate-800">{item.frequency}</span>
                      </div>
                      <div>
                        <span className="text-[10px] uppercase text-slate-500 font-bold block">Duration</span>
                        <span className="font-bold text-slate-800">{item.duration}</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] text-slate-500">
                        For: {rx.family_member_name || rx.patient_name_snapshot}
                      </span>
                      <Link
                        href={`/pharmacies?search=${encodeURIComponent(item.medicine_name)}&rxId=${rx.id}`}
                        className="text-xs font-bold text-[#0F766E] hover:underline"
                      >
                        Compare Pharmacy Prices →
                      </Link>
                    </div>
                  </article>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* 2. MY LABORATORY TESTS */}
      {!loading && tab === "my-lab-tests" && (
        <div className="space-y-4">
          <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
                My Prescribed Laboratory Tests
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Doctor-recommended laboratory diagnostics shown separately from medicines. Book tests at verified Peshawar labs or request home sample collection.
              </p>
            </div>
            <Link
              href="/laboratories"
              className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white min-h-[42px] shrink-0"
            >
              Open Laboratory Marketplace →
            </Link>
          </div>

          {activePrescriptions.every(
            (rx) => !Array.isArray(rx.prescribed_tests) || rx.prescribed_tests.length === 0
          ) ? (
            <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
              <p className="text-base font-bold text-slate-800">
                No structured prescribed lab tests found
              </p>
              <p className="text-xs sm:text-sm text-slate-500 max-w-lg mx-auto">
                When your doctor attaches structured laboratory tests to a prescription, they will appear here automatically. You can also compare diagnostic tests and book directly from the Laboratory Marketplace.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {activePrescriptions.flatMap((rx) =>
                (rx.prescribed_tests || []).map((testEntry, idx) => {
                  const testName =
                    typeof testEntry === "string" ? testEntry : testEntry.test_name;
                  const testNotes =
                    typeof testEntry === "string" ? null : testEntry.notes;
                  return (
                    <article
                      key={`rx-test-${rx.id}-${idx}`}
                      className="rounded-2xl border border-indigo-200/80 bg-white p-4 sm:p-5 space-y-2 shadow-2xs"
                    >
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                        {testName}
                      </h3>
                      <p className="text-xs font-semibold text-[#0F766E]">
                        Ordered by {rx.doctor_name_snapshot} • Rx #{rx.id}
                      </p>
                      {testNotes && <p className="text-xs text-slate-600">{testNotes}</p>}
                      <div className="pt-1 flex justify-end">
                        <Link
                          href={`/laboratories?search=${encodeURIComponent(testName)}&rxId=${rx.id}`}
                          className="text-xs font-bold text-indigo-700 hover:underline"
                        >
                          Compare Laboratories →
                        </Link>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* 3. MY PHARMACY ORDERS */}
      {!loading && tab === "my-orders" && (
        <div className="space-y-4">
          <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
                My Pharmacy Orders
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Track medicine orders, home delivery assignments, and receipts from approved Peshawar pharmacies.
              </p>
            </div>
            <Link
              href="/pharmacies"
              className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white min-h-[42px] shrink-0"
            >
              Order Medicines →
            </Link>
          </div>

          {orders.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
              <p className="text-base font-bold text-slate-800">No pharmacy orders recorded</p>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Orders placed with approved Peshawar pharmacies will appear here once backend order APIs are connected.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {orders.map((order) => (
                <article
                  key={order.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                      {order.pharmacy_name} • Order #{order.order_reference || order.id}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[11px] font-bold text-slate-700 uppercase">
                        {order.payment_method.replace(/_/g, " ")} • {order.payment_status}
                      </span>
                      <span className="rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-xs font-bold text-[#0F766E] uppercase">
                        {order.status.replace(/_/g, " ")}
                      </span>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 break-words">
                    Total: <strong>{formatCurrencyPkr(order.total_pkr)}</strong> • Mode:{" "}
                    {order.fulfillment_mode === "home_delivery" ? "Home Delivery" : "Pharmacy Pickup"}
                    {order.prescription_id ? ` • Linked Rx #${order.prescription_id}` : ""}
                    {order.assigned_rider_name
                      ? ` • Rider: ${order.assigned_rider_name}${order.assigned_rider_phone ? ` (${order.assigned_rider_phone})` : ""}`
                      : ""}
                  </p>
                  {order.fulfillment_mode === "home_delivery" && order.delivery_address && (
                    <p className="text-xs text-slate-600">
                      Delivery Address: {order.delivery_address}
                    </p>
                  )}
                  {Array.isArray(order.items) && order.items.length > 0 && (
                    <ul className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs space-y-1">
                      {order.items.map((item, idx) => (
                        <li
                          key={`${order.id}-pat-item-${item.id ?? idx}`}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="font-semibold text-slate-800">
                            {item.medicine_name}
                            {item.strength ? ` (${item.strength})` : ""} × {item.quantity}
                          </span>
                          <span className="font-bold text-slate-700">
                            {formatCurrencyPkr(
                              item.line_total_pkr ?? item.unit_price_pkr * item.quantity
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {order.status === "pending" && (
                    <div className="pt-1">
                      <button
                        type="button"
                        disabled={cancellingOrderId === order.id}
                        onClick={() => {
                          setCancelConfirmError("");
                          setPendingCancelTarget({
                            kind: "order",
                            id: order.id,
                            label: `Pharmacy Order #${order.order_reference || order.id}`,
                          });
                        }}
                        className="rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 text-xs font-bold text-rose-700 cursor-pointer disabled:opacity-50"
                      >
                        {cancellingOrderId === order.id ? "Cancelling..." : "Cancel Pending Order"}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. HOME SAMPLE COLLECTION */}
      {!loading && tab === "sample-collection" && (
        <div className="space-y-4">
          <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
                Home Sample Collection &amp; Lab Bookings
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Monitor home phlebotomy visits, assigned sample collectors, and laboratory test booking status.
              </p>
            </div>
            <Link
              href="/laboratories"
              className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white min-h-[42px] shrink-0"
            >
              Book Lab Test →
            </Link>
          </div>

          {labBookings.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
              <p className="text-base font-bold text-slate-800">No laboratory bookings recorded</p>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Your home sample collection requests and walk-in lab appointments will appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {labBookings.map((bk) => (
                <article
                  key={bk.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                      {bk.laboratory_name} • Booking #{bk.booking_reference || bk.id}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {bk.report_record_id && (
                        <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                          Report Ready
                        </span>
                      )}
                      <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-xs font-bold text-indigo-800 uppercase">
                        {bk.status.replace(/_/g, " ")}
                      </span>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 break-words">
                    Scheduled: {formatDate(bk.preferred_date)} ({bk.preferred_time_slot}) •{" "}
                    {bk.collection_mode === "home_sample_collection"
                      ? "Home Sample Collection"
                      : "Laboratory Visit"}
                    {bk.branch_name ? ` • Branch: ${bk.branch_name}` : ""}
                    {bk.family_member_name ? ` • For: ${bk.family_member_name}` : ""} • Total:{" "}
                    <strong>{formatCurrencyPkr(bk.total_pkr)}</strong>
                    {bk.assigned_collector_name
                      ? ` • Collector: ${bk.assigned_collector_name}${bk.assigned_collector_phone ? ` (${bk.assigned_collector_phone})` : ""}`
                      : ""}
                  </p>
                  {Array.isArray(bk.tests) && bk.tests.length > 0 && (
                    <ul className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs space-y-1">
                      {bk.tests.map((testItem, idx) => (
                        <li
                          key={`${bk.id}-pat-test-${testItem.test_listing_id ?? idx}`}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="font-semibold text-slate-800">{testItem.test_name}</span>
                          <span className="font-bold text-slate-700">
                            {formatCurrencyPkr(testItem.price_pkr)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    {bk.report_record_id && (
                      <button
                        type="button"
                        disabled={fileLoadingId === bk.report_record_id}
                        onClick={() =>
                          void handleOpenLabRecordById(
                            bk.report_record_id as number,
                            `${bk.booking_reference || bk.id}-report`
                          )
                        }
                        className="rounded-lg bg-[#0F766E] hover:bg-[#115E59] px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {fileLoadingId === bk.report_record_id
                          ? "Opening Report..."
                          : "View Lab Report"}
                      </button>
                    )}
                    {bk.status === "pending" && (
                      <button
                        type="button"
                        disabled={cancellingBookingId === bk.id}
                        onClick={() => {
                          setCancelConfirmError("");
                          setPendingCancelTarget({
                            kind: "booking",
                            id: bk.id,
                            label: `Laboratory Booking #${bk.booking_reference || bk.id}`,
                          });
                        }}
                        className="rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 text-xs font-bold text-rose-700 cursor-pointer disabled:opacity-50"
                      >
                        {cancellingBookingId === bk.id ? "Cancelling..." : "Cancel Pending Booking"}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 5. DELIVERY TRACKING & CONSENTED LOCATION */}
      {!loading && tab === "delivery-tracking" && (
        <div className="space-y-5">
          <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div>
                <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
                  Live Delivery &amp; Sample Collection Tracking
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  Manage your Peshawar delivery coordinates with explicit permission and monitor authorized active assignments. Live updates automatically stop once completed or cancelled.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-bold text-slate-700">
                  {socketStatus === "connected"
                    ? "Live Tracking: Real-Time Connected"
                    : socketStatus === "connecting"
                      ? "Live Tracking: Connecting..."
                      : activeTrackingIds.length > 0
                        ? "Live Tracking: REST Fallback Active"
                        : "Live Tracking: Idle"}
                </span>
                <button
                  type="button"
                  disabled={loading || refreshing}
                  onClick={() => void loadTabContent({ silent: true })}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                >
                  {refreshing && (
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-[#0F766E]" />
                  )}
                  <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
                </button>
              </div>
            </div>

            <LocationPinMap
              mode="picker"
              coordinates={deliveryCoords}
              locationConsentGranted={locationConsent}
              address={deliveryAddress}
              onAddressChange={setDeliveryAddress}
              onCoordinatesChange={(coords, consent) => {
                setDeliveryCoords(coords);
                setLocationConsent(consent);
              }}
              onRevokeLocation={handleRevokeLocation}
              revokingLocation={savingLocation}
            />

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={savingLocation}
                onClick={() => void handleSaveLocationPreference()}
                className="rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50 min-h-[40px]"
              >
                {savingLocation ? "Saving..." : "Save Delivery Address & Pin"}
              </button>
            </div>

            {locationNotice && (
              <div
                role={locationNotice.tone === "error" ? "alert" : "status"}
                className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                  locationNotice.tone === "error"
                    ? "border-rose-200 bg-rose-50 text-rose-800"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                {locationNotice.text}
              </div>
            )}
          </div>

          {trackingAssignments.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
              <p className="text-base font-bold text-slate-800">
                No active delivery or sample collection in progress
              </p>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                When an authorized rider or sample collector is assigned to an active order or booking, pickup-to-destination progress appears here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {trackingAssignments.map((assignment) => {
                const isFinished =
                  assignment.status === "completed" || assignment.status === "cancelled";
                return (
                  <LocationPinMap
                    key={assignment.id}
                    mode="tracking"
                    coordinates={
                      assignment.destination_latitude && assignment.destination_longitude
                        ? {
                            latitude: assignment.destination_latitude,
                            longitude: assignment.destination_longitude,
                          }
                        : null
                    }
                    locationConsentGranted={assignment.patient_location_shared && !isFinished}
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
                      !isFinished && assignment.rider_latitude && assignment.rider_longitude
                        ? {
                            label: "Assigned Rider",
                            coordinates: {
                              latitude: assignment.rider_latitude,
                              longitude: assignment.rider_longitude,
                            },
                            tone: "rider",
                          }
                        : null
                    }
                    assignmentStatusLabel={`${assignment.reference_code} • ${assignment.status.replace(/_/g, " ").toUpperCase()}`}
                    trackingStoppedReason={
                      isFinished ? `Assignment is ${assignment.status}.` : null
                    }
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 6. LABORATORY REPORTS (Connected to Real Backend Medical Records) */}
      {!loading && tab === "lab-reports" && (
        <div className="space-y-4">
          <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
                My Laboratory Reports
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Verified diagnostic &amp; lab report documents stored securely in your private medical records.
              </p>
            </div>
            <Link
              href="/laboratories"
              className="inline-flex items-center justify-center rounded-xl border border-[#0F766E] bg-white hover:bg-teal-50 px-4 py-2.5 text-xs font-bold text-[#0F766E] min-h-[42px] shrink-0"
            >
              Book Diagnostic Test →
            </Link>
          </div>

          {labReports.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
              <p className="text-base font-bold text-slate-800">No laboratory reports uploaded yet</p>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                Lab reports uploaded in Medical Records or released by verified Peshawar laboratories will appear here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {labReports.map((rec) => (
                <article
                  key={rec.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 space-y-2.5 shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                        {rec.title}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {rec.facility_name || "Diagnostic Laboratory"} •{" "}
                        {rec.record_date ? formatDate(rec.record_date) : formatPktDateTime(rec.created_at)}
                      </p>
                    </div>
                    <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                      Lab Report
                    </span>
                  </div>
                  {rec.notes && <p className="text-xs text-slate-600">{rec.notes}</p>}
                  {rec.has_file && (
                    <div className="pt-1 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500">
                        {rec.original_filename || "Report file"}{" "}
                        {rec.file_size_bytes ? `(${formatFileSize(rec.file_size_bytes)})` : ""}
                      </span>
                      <button
                        type="button"
                        disabled={fileLoadingId === rec.id}
                        onClick={() => void handleOpenLabFile(rec)}
                        className="rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                      >
                        {fileLoadingId === rec.id ? "Opening..." : "View Report"}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {(tab === "my-orders" || tab === "sample-collection" || tab === "delivery-tracking") && (
        <MarketplaceComplaintSection
          actorRole="patient"
          idPrefix="pat-cmp"
          subtitle="Having an issue with a pharmacy order, laboratory booking, sample collection, or delivery rider? Submit a formal complaint for Doctor Markaz Admin review."
          referenceHints={[
            ...orders.slice(0, 3).map((o) => ({
              label: `Order ${o.order_reference || o.id}`,
              targetType: "order" as const,
              targetId: o.id,
            })),
            ...labBookings.slice(0, 3).map((b) => ({
              label: `Booking ${b.booking_reference || b.id}`,
              targetType: "booking" as const,
              targetId: b.id,
            })),
          ]}
          onUnauthorized={onUnauthorized}
        />
      )}

      <PrivateDocumentPreviewModal
        preview={previewState}
        onClose={() => {
          revokePreviewUrl();
          setPreviewState(null);
        }}
      />

      <ConfirmDialog
        isOpen={Boolean(pendingCancelTarget)}
        title={pendingCancelTarget ? `Cancel ${pendingCancelTarget.label}?` : "Confirm Cancel"}
        message={
          pendingCancelTarget
            ? `Confirm cancelling ${pendingCancelTarget.label}. Once cancelled, this pending request cannot be reopened.`
            : ""
        }
        confirmLabel="Cancel Request"
        loadingLabel="Cancelling..."
        variant="destructive"
        loading={
          pendingCancelTarget
            ? pendingCancelTarget.kind === "order"
              ? cancellingOrderId === pendingCancelTarget.id
              : cancellingBookingId === pendingCancelTarget.id
            : false
        }
        error={cancelConfirmError}
        onConfirm={handleConfirmCancelTarget}
        onCancel={() => {
          if (cancellingOrderId !== null || cancellingBookingId !== null) return;
          setCancelConfirmError("");
          setPendingCancelTarget(null);
        }}
      />
    </section>
  );
}
