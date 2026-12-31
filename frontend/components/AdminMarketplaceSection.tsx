"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatCurrencyPkr } from "@/lib/api";
import {
  getAdminMarketplaceOverview,
  updateAdminComplaintStatus,
  updateAdminMarketplacePartnerStatus,
  type DeliveryAssignment,
  type DeliveryRiderPartner,
  type LaboratoryBooking,
  type LaboratoryPartner,
  type LaboratoryTestListing,
  type MarketplaceComplaint,
  type MarketplacePartnerAuditLog,
  type PharmacyMedicineListing,
  type PharmacyOrder,
  type PharmacyPartner,
  type VerificationStatus,
} from "@/lib/marketplaceApi";
import { ConfirmDialog } from "./ConfirmDialog";

type PendingPartnerConfirm = {
  partnerType: "pharmacies" | "laboratories" | "riders";
  partnerId: number;
  partnerName: string;
  nextStatus: VerificationStatus;
};

export function AdminMarketplaceSection({
  onUnauthorized,
}: {
  onUnauthorized: () => void;
}) {
  const [activeTab, setActiveTab] = useState<
    "partners" | "operations" | "complaints" | "listings" | "audit"
  >("partners");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [backendNotice, setBackendNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const [pharmacies, setPharmacies] = useState<PharmacyPartner[]>([]);
  const [laboratories, setLaboratories] = useState<LaboratoryPartner[]>([]);
  const [riders, setRiders] = useState<DeliveryRiderPartner[]>([]);
  const [orders, setOrders] = useState<PharmacyOrder[]>([]);
  const [bookings, setBookings] = useState<LaboratoryBooking[]>([]);
  const [assignments, setAssignments] = useState<DeliveryAssignment[]>([]);
  const [complaints, setComplaints] = useState<MarketplaceComplaint[]>([]);
  const [medicineListings, setMedicineListings] = useState<PharmacyMedicineListing[]>([]);
  const [testListings, setTestListings] = useState<LaboratoryTestListing[]>([]);
  const [auditLogs, setAuditLogs] = useState<MarketplacePartnerAuditLog[]>([]);

  const [confirmAction, setConfirmAction] = useState<PendingPartnerConfirm | null>(null);
  const [moderationReason, setModerationReason] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const [updatingComplaintId, setUpdatingComplaintId] = useState<number | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState<Record<number, string>>({});

  const refreshingRef = useRef(false);
  const refreshEpochRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);

  const loadOverview = useCallback(
    async ({
      signal,
      silent = false,
      force = false,
    }: { signal?: AbortSignal; silent?: boolean; force?: boolean } = {}) => {
      if (silent && refreshingRef.current && !force) return;

      refreshAbortRef.current?.abort();
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const forwardAbort = () => controller.abort();
      signal?.addEventListener("abort", forwardAbort, { once: true });
      const requestEpoch = ++refreshEpochRef.current;

      if (silent) {
        refreshingRef.current = true;
        setRefreshing(true);
      } else {
        setLoading(true);
        setBackendNotice("");
        setErrorMsg("");
      }

      const res = await getAdminMarketplaceOverview(controller.signal);
      signal?.removeEventListener("abort", forwardAbort);
      if (controller.signal.aborted || requestEpoch < refreshEpochRef.current) {
        if (requestEpoch >= refreshEpochRef.current) {
          refreshingRef.current = false;
          setRefreshing(false);
          if (!silent) setLoading(false);
        }
        return;
      }

      refreshingRef.current = false;
      setRefreshing(false);
      if (!silent) setLoading(false);

      if (!res.ok) {
        if (res.unauthorized) {
          onUnauthorized();
          return;
        }
        if (res.backendPending) {
          setBackendNotice(res.message);
          return;
        }
        setErrorMsg(res.message);
        return;
      }

      setPharmacies(res.data.pharmacies || []);
      setLaboratories(res.data.laboratories || []);
      setRiders(res.data.riders || []);
      setOrders(res.data.orders || []);
      setBookings(res.data.bookings || []);
      setAssignments(res.data.assignments || []);
      setComplaints(res.data.complaints || []);
      setMedicineListings(res.data.medicine_listings || []);
      setTestListings(res.data.test_listings || []);
      setAuditLogs(res.data.audit_logs || []);
    },
    [onUnauthorized]
  );

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => loadOverview({ signal: controller.signal }));
    return () => {
      controller.abort();
      refreshAbortRef.current?.abort();
    };
  }, [loadOverview]);

  const handleConfirmPartnerStatus = async () => {
    if (!confirmAction || actionBusy) return;
    setActionBusy(true);
    setConfirmError("");
    setErrorMsg("");
    setStatusMessage("");
    const trimmedReason = moderationReason.trim() || undefined;
    const res = await updateAdminMarketplacePartnerStatus(
      confirmAction.partnerType,
      confirmAction.partnerId,
      confirmAction.nextStatus,
      trimmedReason
    );
    setActionBusy(false);

    if (!res.ok) {
      if (res.unauthorized) {
        setConfirmAction(null);
        setModerationReason("");
        onUnauthorized();
        return;
      }
      setConfirmError(res.message);
      setErrorMsg(res.message);
      return;
    }

    setConfirmAction(null);
    setModerationReason("");
    setStatusMessage(res.data.message || "Partner status updated.");
    void loadOverview({ silent: true, force: true });
  };

  const handleComplaintStatus = async (
    complaintId: number,
    status: MarketplaceComplaint["status"]
  ) => {
    if (updatingComplaintId !== null) return;
    setErrorMsg("");
    setStatusMessage("");
    setUpdatingComplaintId(complaintId);
    const note = resolutionNotes[complaintId]?.trim() || undefined;
    const res = await updateAdminComplaintStatus(complaintId, status, note);
    setUpdatingComplaintId(null);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized();
        return;
      }
      setErrorMsg(res.message);
      return;
    }
    setStatusMessage(res.data.message || "Complaint updated.");
    void loadOverview({ silent: true, force: true });
  };

  return (
    <section className="mb-8 sm:mb-10 overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
      <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
            Healthcare Marketplace Operations (Pharmacies, Labs &amp; Riders)
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Verify Peshawar pharmacies, diagnostic laboratories, and delivery riders, and monitor orders, listings, and service complaints.
          </p>
        </div>

        <button
          type="button"
          disabled={loading || refreshing}
          onClick={() => void loadOverview({ silent: true })}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-[#0F766E] cursor-pointer self-start sm:self-auto disabled:opacity-50"
        >
          {refreshing && (
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-[#0F766E]" />
          )}
          <span>{refreshing ? "Refreshing..." : "Refresh Marketplace"}</span>
        </button>
      </div>

      <div className="px-4 sm:px-6 pt-3 border-b border-slate-100 flex flex-wrap gap-3">
        {[
          { id: "partners", label: `Partners (${pharmacies.length + laboratories.length + riders.length})` },
          { id: "operations", label: `Orders & Assignments (${orders.length + bookings.length + assignments.length})` },
          { id: "complaints", label: `Complaints (${complaints.length})` },
          { id: "listings", label: `Listings (${medicineListings.length + testListings.length})` },
          { id: "audit", label: `Audit History (${auditLogs.length})` },
        ].map((tabItem) => (
          <button
            key={tabItem.id}
            type="button"
            onClick={() =>
              setActiveTab(
                tabItem.id as "partners" | "operations" | "complaints" | "listings" | "audit"
              )
            }
            className={`pb-3 px-2 text-xs sm:text-sm font-bold border-b-2 cursor-pointer ${
              activeTab === tabItem.id
                ? "border-[#0F766E] text-[#0F766E]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {tabItem.label}
          </button>
        ))}
      </div>

      <div className="p-4 sm:p-6 space-y-5">
        {backendNotice && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-950">
            <p className="font-bold">Admin Marketplace Backend Endpoints Pending</p>
            <p className="mt-0.5">{backendNotice}</p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
            {errorMsg}
          </div>
        )}

        {statusMessage && (
          <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
            {statusMessage}
          </div>
        )}

        {loading && (
          <p className="text-xs sm:text-sm text-slate-500">Loading marketplace operations...</p>
        )}

        {!loading && activeTab === "partners" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Pharmacies */}
            <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
              <h3 className="text-sm font-extrabold text-slate-900">
                Pharmacies ({pharmacies.length})
              </h3>
              {pharmacies.length === 0 ? (
                <p className="text-xs text-slate-500">No pharmacy registrations loaded.</p>
              ) : (
                pharmacies.map((ph) => (
                  <div key={ph.id} className="rounded-xl border border-slate-200 p-3 text-xs space-y-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong className="text-slate-900 break-words">{ph.pharmacy_name}</strong>
                      <span className="uppercase font-bold text-[#0F766E]">
                        {ph.verification_status}
                      </span>
                    </div>
                    <p className="text-slate-500 break-words">License: {ph.license_number}</p>
                    {ph.verification_reason && (
                      <p className="text-[11px] text-slate-600 break-words">
                        Note: {ph.verification_reason}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={actionBusy || ph.verification_status === "approved"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "pharmacies",
                            partnerId: ph.id,
                            partnerName: ph.pharmacy_name,
                            nextStatus: "approved",
                          });
                        }}
                        className="rounded-lg bg-[#0F766E] px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || ph.verification_status === "under_review"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "pharmacies",
                            partnerId: ph.id,
                            partnerName: ph.pharmacy_name,
                            nextStatus: "under_review",
                          });
                        }}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Under Review
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || ph.verification_status === "rejected"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "pharmacies",
                            partnerId: ph.id,
                            partnerName: ph.pharmacy_name,
                            nextStatus: "rejected",
                          });
                        }}
                        className="rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] font-bold text-rose-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || ph.verification_status === "suspended"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "pharmacies",
                            partnerId: ph.id,
                            partnerName: ph.pharmacy_name,
                            nextStatus: "suspended",
                          });
                        }}
                        className="rounded-lg border border-amber-200 px-2.5 py-1 text-[11px] font-bold text-amber-800 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Suspend
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Laboratories */}
            <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
              <h3 className="text-sm font-extrabold text-slate-900">
                Laboratories ({laboratories.length})
              </h3>
              {laboratories.length === 0 ? (
                <p className="text-xs text-slate-500">No laboratory registrations loaded.</p>
              ) : (
                laboratories.map((lab) => (
                  <div key={lab.id} className="rounded-xl border border-slate-200 p-3 text-xs space-y-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong className="text-slate-900 break-words">{lab.laboratory_name}</strong>
                      <span className="uppercase font-bold text-[#0F766E]">
                        {lab.verification_status}
                      </span>
                    </div>
                    <p className="text-slate-500 break-words">Reg: {lab.registration_number}</p>
                    {lab.verification_reason && (
                      <p className="text-[11px] text-slate-600 break-words">
                        Note: {lab.verification_reason}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={actionBusy || lab.verification_status === "approved"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "laboratories",
                            partnerId: lab.id,
                            partnerName: lab.laboratory_name,
                            nextStatus: "approved",
                          });
                        }}
                        className="rounded-lg bg-[#0F766E] px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || lab.verification_status === "under_review"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "laboratories",
                            partnerId: lab.id,
                            partnerName: lab.laboratory_name,
                            nextStatus: "under_review",
                          });
                        }}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Under Review
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || lab.verification_status === "rejected"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "laboratories",
                            partnerId: lab.id,
                            partnerName: lab.laboratory_name,
                            nextStatus: "rejected",
                          });
                        }}
                        className="rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] font-bold text-rose-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || lab.verification_status === "suspended"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "laboratories",
                            partnerId: lab.id,
                            partnerName: lab.laboratory_name,
                            nextStatus: "suspended",
                          });
                        }}
                        className="rounded-lg border border-amber-200 px-2.5 py-1 text-[11px] font-bold text-amber-800 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Suspend
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Riders */}
            <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
              <h3 className="text-sm font-extrabold text-slate-900">
                Delivery Riders ({riders.length})
              </h3>
              {riders.length === 0 ? (
                <p className="text-xs text-slate-500">No delivery rider registrations loaded.</p>
              ) : (
                riders.map((rd) => (
                  <div key={rd.id} className="rounded-xl border border-slate-200 p-3 text-xs space-y-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <strong className="text-slate-900 break-words">{rd.full_name}</strong>
                      <span className="uppercase font-bold text-[#0F766E]">
                        {rd.verification_status}
                      </span>
                    </div>
                    <p className="text-slate-500">
                      {rd.vehicle_type} • {rd.service_type}
                    </p>
                    {rd.verification_reason && (
                      <p className="text-[11px] text-slate-600 break-words">
                        Note: {rd.verification_reason}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={actionBusy || rd.verification_status === "approved"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "riders",
                            partnerId: rd.id,
                            partnerName: rd.full_name,
                            nextStatus: "approved",
                          });
                        }}
                        className="rounded-lg bg-[#0F766E] px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || rd.verification_status === "under_review"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "riders",
                            partnerId: rd.id,
                            partnerName: rd.full_name,
                            nextStatus: "under_review",
                          });
                        }}
                        className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Under Review
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || rd.verification_status === "rejected"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "riders",
                            partnerId: rd.id,
                            partnerName: rd.full_name,
                            nextStatus: "rejected",
                          });
                        }}
                        className="rounded-lg border border-rose-200 px-2.5 py-1 text-[11px] font-bold text-rose-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy || rd.verification_status === "suspended"}
                        onClick={() => {
                          setConfirmError("");
                          setModerationReason("");
                          setConfirmAction({
                            partnerType: "riders",
                            partnerId: rd.id,
                            partnerName: rd.full_name,
                            nextStatus: "suspended",
                          });
                        }}
                        className="rounded-lg border border-amber-200 px-2.5 py-1 text-[11px] font-bold text-amber-800 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        Suspend
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {!loading && activeTab === "operations" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
            <div className="rounded-2xl border border-slate-200 p-4 space-y-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Pharmacy Orders ({orders.length})
              </h3>
              {orders.length === 0 ? (
                <p className="text-slate-500">No pharmacy orders recorded.</p>
              ) : (
                orders.map((o) => (
                  <div key={o.id} className="rounded-xl border border-slate-200 p-2.5">
                    <p className="font-bold text-slate-900">
                      #{o.order_reference || o.id} • {o.pharmacy_name}
                    </p>
                    <p className="text-slate-500">
                      {formatCurrencyPkr(o.total_pkr)} • {o.status}
                    </p>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 space-y-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Laboratory Bookings ({bookings.length})
              </h3>
              {bookings.length === 0 ? (
                <p className="text-slate-500">No laboratory bookings recorded.</p>
              ) : (
                bookings.map((b) => (
                  <div key={b.id} className="rounded-xl border border-slate-200 p-2.5">
                    <p className="font-bold text-slate-900">
                      #{b.booking_reference || b.id} • {b.laboratory_name}
                    </p>
                    <p className="text-slate-500">
                      {formatCurrencyPkr(b.total_pkr)} • {b.status}
                    </p>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 space-y-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Delivery Assignments ({assignments.length})
              </h3>
              {assignments.length === 0 ? (
                <p className="text-slate-500">No delivery assignments active.</p>
              ) : (
                assignments.map((a) => (
                  <div key={a.id} className="rounded-xl border border-slate-200 p-2.5">
                    <p className="font-bold text-slate-900">
                      {a.reference_code} • {a.partner_name}
                    </p>
                    <p className="text-slate-500">{a.status}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {!loading && activeTab === "complaints" && (
          <div className="space-y-3 text-xs">
            {complaints.length === 0 ? (
              <p className="text-slate-500">No marketplace complaints or service issues reported.</p>
            ) : (
              complaints.map((c) => (
                <div key={c.id} className="rounded-xl border border-slate-200 p-4 space-y-2.5">
                  <div className="flex flex-wrap justify-between gap-2">
                    <div className="min-w-0">
                      <strong className="text-sm text-slate-900 break-words">{c.subject}</strong>
                      <p className="text-[11px] text-slate-500">
                        Reported by {c.reporter_name} ({c.reporter_role}) • Target: {c.target_type}
                        {c.target_id ? ` #${c.target_id}` : ""}
                      </p>
                    </div>
                    <span className="uppercase font-bold text-amber-800 shrink-0">{c.status}</span>
                  </div>
                  <p className="text-slate-600 break-words">{c.description}</p>
                  {c.resolution_note && (
                    <p className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-slate-700 break-words">
                      <strong>Resolution Note:</strong> {c.resolution_note}
                    </p>
                  )}
                  <input
                    type="text"
                    maxLength={1000}
                    value={resolutionNotes[c.id] ?? c.resolution_note ?? ""}
                    onChange={(e) =>
                      setResolutionNotes((prev) => ({
                        ...prev,
                        [c.id]: e.target.value,
                      }))
                    }
                    placeholder="Admin investigation / resolution note (optional)"
                    aria-label={`Resolution note for complaint ${c.id}`}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={updatingComplaintId !== null || c.status === "investigating"}
                      onClick={() => void handleComplaintStatus(c.id, "investigating")}
                      className="rounded-lg border border-slate-300 px-3 py-1 font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {updatingComplaintId === c.id ? "Updating..." : "Mark Investigating"}
                    </button>
                    <button
                      type="button"
                      disabled={updatingComplaintId !== null || c.status === "resolved"}
                      onClick={() => void handleComplaintStatus(c.id, "resolved")}
                      className="rounded-lg bg-[#0F766E] px-3 py-1 font-bold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      Resolve
                    </button>
                    <button
                      type="button"
                      disabled={updatingComplaintId !== null || c.status === "dismissed"}
                      onClick={() => void handleComplaintStatus(c.id, "dismissed")}
                      className="rounded-lg border border-rose-200 px-3 py-1 font-bold text-rose-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {!loading && activeTab === "listings" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            <div className="rounded-2xl border border-slate-200 p-4 space-y-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Medicine Listings ({medicineListings.length})
              </h3>
              {medicineListings.length === 0 ? (
                <p className="text-slate-500">No medicine listings available.</p>
              ) : (
                medicineListings.map((m) => (
                  <div key={m.id} className="rounded-xl border border-slate-200 p-2.5 flex flex-wrap justify-between gap-2">
                    <span className="break-words min-w-0">
                      <strong>{m.medicine_name}</strong> • {m.pharmacy_name}
                    </span>
                    <span className="font-bold text-[#0F766E] shrink-0">
                      {formatCurrencyPkr(m.unit_price_pkr)}
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 space-y-2">
              <h3 className="text-sm font-extrabold text-slate-900">
                Diagnostic Test Listings ({testListings.length})
              </h3>
              {testListings.length === 0 ? (
                <p className="text-slate-500">No diagnostic test listings available.</p>
              ) : (
                testListings.map((t) => (
                  <div key={t.id} className="rounded-xl border border-slate-200 p-2.5 flex flex-wrap justify-between gap-2">
                    <span className="break-words min-w-0">
                      <strong>{t.test_name}</strong> • {t.laboratory_name}
                    </span>
                    <span className="font-bold text-[#0F766E] shrink-0">
                      {formatCurrencyPkr(t.price_pkr)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        {!loading && activeTab === "audit" && (
          <div className="space-y-2.5 text-xs">
            <h3 className="text-sm font-extrabold text-slate-900">
              Immutable Partner Verification Audit Logs ({auditLogs.length})
            </h3>
            {auditLogs.length === 0 ? (
              <p className="text-slate-500">No marketplace partner audit entries recorded.</p>
            ) : (
              <div className="space-y-2">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-xl border border-slate-200 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                  >
                    <div className="space-y-0.5">
                      <p className="font-bold text-slate-900">
                        {log.partner_type.toUpperCase()} #{log.partner_id} •{" "}
                        {log.previous_status ? `${log.previous_status} → ` : ""}
                        <span className="text-[#0F766E]">{log.new_status}</span> ({log.action})
                      </p>
                      <p className="text-slate-500">
                        Actor: {log.actor_name || "System"} ({log.actor_role})
                        {log.reason ? ` • Reason: ${log.reason}` : ""}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-500 shrink-0">
                      {new Date(log.created_at).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        title={
          confirmAction
            ? `Confirm ${confirmAction.nextStatus.toUpperCase()} Partner`
            : "Confirm Action"
        }
        message={
          confirmAction
            ? `Are you sure you want to mark "${confirmAction.partnerName}" as ${confirmAction.nextStatus}?`
            : ""
        }
        confirmLabel={confirmAction ? `Confirm ${confirmAction.nextStatus}` : "Confirm"}
        variant={confirmAction?.nextStatus === "approved" ? "default" : "destructive"}
        loading={actionBusy}
        error={confirmError}
        onConfirm={() => void handleConfirmPartnerStatus()}
        onCancel={() => {
          if (!actionBusy) {
            setConfirmError("");
            setConfirmAction(null);
            setModerationReason("");
          }
        }}
      >
        <div>
          <label
            htmlFor="admin-partner-reason"
            className="block text-xs font-bold text-slate-700 mb-1"
          >
            Moderation Reason / Feedback (Optional)
          </label>
          <textarea
            id="admin-partner-reason"
            rows={2}
            maxLength={500}
            value={moderationReason}
            onChange={(e) => setModerationReason(e.target.value)}
            placeholder="Enter license verification notes or rejection/suspension reason..."
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-800"
          />
        </div>
      </ConfirmDialog>
    </section>
  );
}
