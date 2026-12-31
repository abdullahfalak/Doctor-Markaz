"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatCurrencyPkr, formatDate } from "@/lib/api";
import { validateMedicalUploadFile } from "@/lib/clinicalApi";
import {
  createLaboratoryBranch,
  fetchPeshawarAreas,
  getLaboratoryDashboardOverview,
  updateLaboratoryBookingAction,
  uploadLaboratoryReportFile,
  upsertLaboratoryTest,
  type Coordinates,
  type DeliveryRiderPartner,
  type LabBookingStatus,
  type LaboratoryBooking,
  type LaboratoryBranch,
  type LaboratoryPartner,
  type LaboratoryTestListing,
  type PeshawarAreaOption,
} from "@/lib/marketplaceApi";
import { ConfirmDialog, type ConfirmDialogVariant } from "@/components/ConfirmDialog";
import { LocationPinMap } from "@/components/LocationPinMap";
import { MarketplaceComplaintSection } from "@/components/MarketplaceComplaintSection";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";

type PendingBookingConfirm = {
  bookingId: number;
  title: string;
  message: string;
  confirmLabel: string;
  loadingLabel: string;
  variant: ConfirmDialogVariant;
  payload: { status?: LabBookingStatus; collector_id?: number | null };
};

export default function LaboratoryDashboardPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [backendNotice, setBackendNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const [lab, setLab] = useState<LaboratoryPartner | null>(null);
  const [branches, setBranches] = useState<LaboratoryBranch[]>([]);
  const [areas, setAreas] = useState<PeshawarAreaOption[]>([]);
  const [tests, setTests] = useState<LaboratoryTestListing[]>([]);
  const [bookings, setBookings] = useState<LaboratoryBooking[]>([]);
  const [collectors, setCollectors] = useState<DeliveryRiderPartner[]>([]);
  const [activeTab, setActiveTab] = useState<"tests" | "bookings" | "branches" | "support">(
    "bookings"
  );

  const [editingTestId, setEditingTestId] = useState<number | null>(null);
  const [testName, setTestName] = useState("");
  const [testCode, setTestCode] = useState("");
  const [category, setCategory] = useState("");
  const [sampleType, setSampleType] = useState("Blood");
  const [turnaroundHours, setTurnaroundHours] = useState("24");
  const [pricePkr, setPricePkr] = useState("");
  const [prepNotes, setPrepNotes] = useState("");
  const [testAvailable, setTestAvailable] = useState(true);
  const [savingTest, setSavingTest] = useState(false);

  // Branch creation form state
  const [branchName, setBranchName] = useState("");
  const [branchAreaId, setBranchAreaId] = useState("");
  const [branchAddress, setBranchAddress] = useState("");
  const [branchPhone, setBranchPhone] = useState("");
  const [branchHomeCollection, setBranchHomeCollection] = useState(true);
  const [branchCoords, setBranchCoords] = useState<Coordinates | null>(null);
  const [branchCoordsShared, setBranchCoordsShared] = useState(false);
  const [showBranchMap, setShowBranchMap] = useState(false);
  const [savingBranch, setSavingBranch] = useState(false);
  const [updatingBookingId, setUpdatingBookingId] = useState<number | null>(null);
  const [uploadingReportBookingId, setUploadingReportBookingId] = useState<number | null>(null);

  const [selectedCollectorByBooking, setSelectedCollectorByBooking] = useState<
    Record<number, string>
  >({});
  const [pendingConfirm, setPendingConfirm] = useState<PendingBookingConfirm | null>(null);
  const [confirmError, setConfirmError] = useState("");

  const refreshingRef = useRef(false);
  const refreshEpochRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);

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

      const requestEpoch = ++refreshEpochRef.current;

      if (silent) {
        refreshingRef.current = true;
        setRefreshing(true);
      } else {
        setLoading(true);
        setBackendNotice("");
        setErrorMsg("");
      }

      const res = await getLaboratoryDashboardOverview(controller.signal);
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
      if (!silent) {
        setLoading(false);
      }

      if (!res.ok) {
        if (res.unauthorized) {
          router.push("/login?redirect=/laboratory-dashboard");
          return;
        }
        if (res.backendPending) {
          setBackendNotice(res.message);
          return;
        }
        setErrorMsg(res.message);
        return;
      }

      setLab(res.data.laboratory || null);
      setBranches(res.data.branches || []);
      setTests(res.data.tests || []);
      setBookings(res.data.bookings || []);
      setCollectors(res.data.collectors || []);

      if (!silent) {
        void fetchPeshawarAreas(controller.signal).then((aRes) => {
          if (aRes.ok && !controller.signal.aborted) {
            setAreas(aRes.data.areas || []);
          }
        });
      }
    },
    [router]
  );

  useEffect(() => {
    return () => {
      refreshAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!authorized || loading) return;

    const runPoll = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (
        savingTest ||
        savingBranch ||
        updatingBookingId !== null ||
        uploadingReportBookingId !== null ||
        pendingConfirm
      ) {
        return;
      }
      void loadDashboard({ silent: true });
    };

    const interval = setInterval(runPoll, 30000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        runPoll();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [
    authorized,
    loading,
    loadDashboard,
    pendingConfirm,
    savingBranch,
    savingTest,
    updatingBookingId,
    uploadingReportBookingId,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      const rawUser =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;
      if (!token || !rawUser) {
        router.push("/login?redirect=/laboratory-dashboard");
        return;
      }
      try {
        const parsed = JSON.parse(rawUser) as { role?: string };
        if (String(parsed.role || "").toLowerCase() !== "laboratory") {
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

  const handleSaveTest = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setStatusMessage("");
    setSavingTest(true);
    const res = await upsertLaboratoryTest({
      ...(editingTestId ? { id: editingTestId } : {}),
      test_name: testName.trim(),
      test_code: testCode.trim() || undefined,
      category: category.trim() || undefined,
      sample_type: sampleType.trim() || undefined,
      turnaround_hours: Math.max(1, Number(turnaroundHours) || 24),
      price_pkr: Math.max(0.01, Number(pricePkr) || 0),
      preparation_notes: prepNotes.trim() || undefined,
      is_available: testAvailable,
    });
    setSavingTest(false);
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setEditingTestId(null);
    setTestName("");
    setTestCode("");
    setCategory("");
    setPricePkr("");
    setPrepNotes("");
    setTestAvailable(true);
    setStatusMessage(res.data.message || "Diagnostic test saved.");
    void loadDashboard({ silent: true, force: true });
  };

  const handleToggleTestAvailable = async (t: LaboratoryTestListing) => {
    setErrorMsg("");
    setStatusMessage("");
    const nextAvailable = !t.is_available;
    const res = await upsertLaboratoryTest({
      id: t.id,
      test_name: t.test_name,
      test_code: t.test_code || undefined,
      category: t.category || undefined,
      sample_type: t.sample_type || undefined,
      turnaround_hours: t.turnaround_hours || undefined,
      price_pkr: t.price_pkr,
      preparation_notes: t.preparation_notes || undefined,
      is_available: nextAvailable,
    });
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setStatusMessage(
      nextAvailable
        ? `${t.test_name} marked available.`
        : `${t.test_name} marked unavailable in public catalog.`
    );
    void loadDashboard({ silent: true, force: true });
  };

  const handleCreateBranch = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setStatusMessage("");
    if (branchName.trim().length < 2 || branchAddress.trim().length < 5) {
      setErrorMsg("Branch name and complete Peshawar branch address are required.");
      return;
    }
    setSavingBranch(true);
    const res = await createLaboratoryBranch({
      branch_name: branchName.trim(),
      area_id: branchAreaId ? Number(branchAreaId) : null,
      address: branchAddress.trim(),
      phone: branchPhone.trim() || undefined,
      home_collection_available: branchHomeCollection,
      latitude: branchCoordsShared && branchCoords ? branchCoords.latitude : null,
      longitude: branchCoordsShared && branchCoords ? branchCoords.longitude : null,
    });
    setSavingBranch(false);
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setBranchName("");
    setBranchAreaId("");
    setBranchAddress("");
    setBranchPhone("");
    setBranchCoords(null);
    setBranchCoordsShared(false);
    setShowBranchMap(false);
    setStatusMessage(res.data.message || "Laboratory branch added.");
    void loadDashboard({ silent: true, force: true });
  };

  const handleBookingUpdate = async (
    bookingId: number,
    payload: { status?: LabBookingStatus; collector_id?: number | null }
  ): Promise<{ ok: boolean; message?: string }> => {
    if (updatingBookingId !== null) {
      return { ok: false, message: "Another booking update is already in progress." };
    }
    setErrorMsg("");
    setStatusMessage("");
    setUpdatingBookingId(bookingId);
    const res = await updateLaboratoryBookingAction(bookingId, payload);
    setUpdatingBookingId(null);
    if (!res.ok) {
      setErrorMsg(res.message);
      return { ok: false, message: res.message };
    }
    if (payload.collector_id) {
      setSelectedCollectorByBooking((prev) => {
        if (!(bookingId in prev)) return prev;
        const next = { ...prev };
        delete next[bookingId];
        return next;
      });
    }
    setStatusMessage(res.data.message || "Booking updated.");
    await loadDashboard({ silent: true, force: true });
    return { ok: true };
  };

  const handleConfirmBookingAction = async () => {
    if (!pendingConfirm || updatingBookingId !== null) return;
    setConfirmError("");
    const result = await handleBookingUpdate(pendingConfirm.bookingId, pendingConfirm.payload);
    if (!result.ok) {
      setConfirmError(result.message || "Unable to complete booking action.");
      return;
    }
    setPendingConfirm(null);
  };

  const handleUploadReport = async (bookingId: number, file: File | null) => {
    if (!file) return;
    setErrorMsg("");
    setStatusMessage("");
    const validation = validateMedicalUploadFile(file);
    if (!validation.ok) {
      setErrorMsg(validation.message);
      return;
    }
    setUploadingReportBookingId(bookingId);
    const res = await uploadLaboratoryReportFile(bookingId, file);
    setUploadingReportBookingId(null);
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setStatusMessage(res.data.message || "Laboratory report uploaded securely.");
    void loadDashboard({ silent: true, force: true });
  };

  const isLabApproved = lab?.verification_status === "approved";

  if (!loading && !authorized) {
    return (
      <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B]">
        <MarketplaceNavbar />
        <div className="max-w-xl mx-auto px-4 py-12">
          <div className="rounded-3xl border border-amber-200 bg-white p-8 text-center space-y-4">
            <h1 className="text-xl font-black text-slate-900">Laboratory Account Required</h1>
            <p className="text-xs sm:text-sm text-slate-600">
              This portal is restricted to verified Peshawar Diagnostic Laboratory accounts.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link href="/laboratory/register" className="rounded-xl bg-[#0F766E] px-4 py-2.5 text-xs font-bold text-white">
                Register Laboratory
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
              Doctor Markaz Diagnostic Laboratory Portal
            </p>
            <h1 className="text-2xl sm:text-3xl font-black mt-1">
              {lab?.laboratory_name || "Laboratory Dashboard"}
            </h1>
            <p className="text-xs sm:text-sm text-teal-100 mt-1">
              Manage diagnostic test catalog, home sample collection assignments, and secure PDF/image report uploads.
            </p>
          </div>
          <span className="inline-flex rounded-full bg-white/15 border border-white/30 px-3.5 py-1.5 text-xs font-bold uppercase">
            Status: {loading ? "Loading..." : lab?.verification_status || "Pending"}
          </span>
        </section>

        {loading && (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
            <p className="text-xs font-semibold text-slate-600">Loading laboratory dashboard...</p>
          </div>
        )}

        {backendNotice && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-xs sm:text-sm text-amber-950 space-y-1">
            <p className="font-extrabold">Laboratory Dashboard Backend Endpoints Pending</p>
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

        {lab && lab.verification_status !== "approved" && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-xs sm:text-sm font-semibold text-amber-900 space-y-1">
            <p>
              Admin verification is currently <strong>{lab.verification_status}</strong>. Publishing tests or adding branches is enabled once Doctor Markaz Admin approves your laboratory.
            </p>
            {lab.verification_reason && (
              <p className="text-xs text-amber-800">
                <strong>Admin Reason:</strong> {lab.verification_reason}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between border-b border-slate-200 gap-4">
          <div className="flex flex-wrap gap-4">
            <button
              type="button"
              onClick={() => setActiveTab("bookings")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "bookings"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Bookings &amp; Reports ({bookings.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("tests")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "tests"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Test Catalog ({tests.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("branches")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "branches"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Branches ({branches.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("support")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "support"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Complaints &amp; Support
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

        {!loading && activeTab === "bookings" && (
          <div className="space-y-4">
            {bookings.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <p className="text-base font-bold text-slate-800">No laboratory bookings yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Patient lab visit and home sample collection requests will appear here.
                </p>
              </div>
            ) : (
              bookings.map((bk) => {
                const isTerminal =
                  bk.status === "completed" ||
                  bk.status === "cancelled" ||
                  bk.status === "rejected";
                const busy =
                  updatingBookingId !== null ||
                  uploadingReportBookingId === bk.id ||
                  !isLabApproved;
                const selectedCollectorValue =
                  selectedCollectorByBooking[bk.id] ??
                  (bk.assigned_collector_id ? String(bk.assigned_collector_id) : "");
                const chosenCollectorId = Number(selectedCollectorValue || 0);
                const hasExistingCollector = Boolean(bk.assigned_collector_id);
                const bookingLabel = `#${bk.booking_reference || bk.id}`;
                const approvedCollectors = collectors.filter(
                  (c) => c.verification_status === "approved"
                );
                const currentCollectorUnavailable =
                  Boolean(bk.assigned_collector_id) &&
                  !approvedCollectors.some((c) => c.id === Number(bk.assigned_collector_id));
                const canAccept = bk.status === "pending";
                const canAssignCollector =
                  bk.collection_mode === "home_sample_collection" &&
                  (bk.status === "pending" ||
                    bk.status === "accepted" ||
                    bk.status === "collector_assigned");
                const canMarkSampleCollected =
                  bk.status === "pending" ||
                  bk.status === "accepted" ||
                  bk.status === "collector_assigned";
                const canMarkProcessing =
                  bk.status === "pending" ||
                  bk.status === "accepted" ||
                  bk.status === "collector_assigned" ||
                  bk.status === "sample_collected";
                const canMarkCompleted = !isTerminal;
                const canReject =
                  bk.status === "pending" ||
                  bk.status === "accepted" ||
                  bk.status === "collector_assigned";
                const canUploadReport = bk.status !== "cancelled" && bk.status !== "rejected";

                return (
                  <article
                    key={bk.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                          Booking #{bk.booking_reference || bk.id} • {bk.patient_name || "Patient"}
                        </h3>
                        <p className="text-xs text-slate-600">
                          {formatDate(bk.preferred_date)} ({bk.preferred_time_slot}) •{" "}
                          {bk.collection_mode === "home_sample_collection"
                            ? "Home Sample Collection"
                            : "Lab Visit"}{" "}
                          {bk.branch_name ? `• Branch: ${bk.branch_name}` : ""} • Total:{" "}
                          <strong>{formatCurrencyPkr(bk.total_pkr)}</strong>
                        </p>
                        {bk.collection_mode === "home_sample_collection" && bk.collection_address && (
                          <p className="text-xs text-slate-700">
                            <strong>Collection Address:</strong> {bk.collection_address}
                          </p>
                        )}
                        {bk.assigned_collector_name && (
                          <p className="text-xs font-semibold text-[#0F766E]">
                            Assigned Collector: {bk.assigned_collector_name}
                            {bk.assigned_collector_phone ? ` (${bk.assigned_collector_phone})` : ""}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {bk.report_record_id && (
                          <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                            Report Uploaded ✓
                          </span>
                        )}
                        <span className="rounded-full bg-indigo-50 border border-indigo-200 px-3 py-1 text-xs font-bold text-indigo-800 uppercase">
                          {bk.status.replace(/_/g, " ")}
                        </span>
                      </div>
                    </div>

                    {/* Booked Diagnostic Tests */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Booked Tests ({Array.isArray(bk.tests) ? bk.tests.length : 0})
                      </p>
                      {Array.isArray(bk.tests) && bk.tests.length > 0 ? (
                        <ul className="divide-y divide-slate-200/80 text-xs">
                          {bk.tests.map((testRow, idx) => (
                            <li
                              key={`${bk.id}-test-${testRow.test_listing_id ?? idx}`}
                              className="py-1 flex items-center justify-between gap-2"
                            >
                              <span className="font-semibold text-slate-800">
                                {testRow.test_name}
                              </span>
                              <span className="font-bold text-slate-700">
                                {formatCurrencyPkr(testRow.price_pkr)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-slate-500">No booked test lines attached.</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {canAccept && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleBookingUpdate(bk.id, { status: "accepted" })}
                          className="rounded-lg bg-[#0F766E] px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                        >
                          Accept Booking
                        </button>
                      )}
                      {canMarkSampleCollected && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void handleBookingUpdate(bk.id, { status: "sample_collected" })
                          }
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Mark Sample Collected
                        </button>
                      )}
                      {canMarkProcessing && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleBookingUpdate(bk.id, { status: "processing" })}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Mark Processing
                        </button>
                      )}
                      {canMarkCompleted && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmError("");
                            setPendingConfirm({
                              bookingId: bk.id,
                              title: `Complete Booking ${bookingLabel}?`,
                              message: `Confirm marking booking ${bookingLabel} for ${bk.patient_name || "patient"} as completed. This finalizes the booking and stops home sample collection tracking.`,
                              confirmLabel: "Mark Completed",
                              loadingLabel: "Completing...",
                              variant: "warning",
                              payload: { status: "completed" },
                            });
                          }}
                          className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 cursor-pointer disabled:opacity-50"
                        >
                          Mark Completed
                        </button>
                      )}
                      {canReject && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmError("");
                            setPendingConfirm({
                              bookingId: bk.id,
                              title: `Reject Booking ${bookingLabel}?`,
                              message: `Confirm rejecting booking ${bookingLabel} for ${bk.patient_name || "patient"}. Rejected bookings cannot be reopened.`,
                              confirmLabel: "Reject Booking",
                              loadingLabel: "Rejecting...",
                              variant: "destructive",
                              payload: { status: "rejected" },
                            });
                          }}
                          className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-bold text-rose-700 cursor-pointer disabled:opacity-50"
                        >
                          Reject
                        </button>
                      )}

                      {canAssignCollector && (
                        <div className="flex items-center gap-2">
                          <select
                            value={selectedCollectorValue}
                            disabled={busy}
                            onChange={(e) =>
                              setSelectedCollectorByBooking((prev) => ({
                                ...prev,
                                [bk.id]: e.target.value,
                              }))
                            }
                            aria-label={`Assign collector for booking ${bk.id}`}
                            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs disabled:opacity-50"
                          >
                            <option value="">Select Verified Collector</option>
                            {currentCollectorUnavailable && bk.assigned_collector_id && (
                              <option value={bk.assigned_collector_id} disabled>
                                {bk.assigned_collector_name || `Collector #${bk.assigned_collector_id}`} (Current — Unavailable)
                              </option>
                            )}
                            {approvedCollectors.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.full_name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              if (chosenCollectorId <= 0) {
                                setErrorMsg(
                                  "Please select a verified collector before assigning."
                                );
                                return;
                              }
                              if (
                                hasExistingCollector &&
                                chosenCollectorId === Number(bk.assigned_collector_id)
                              ) {
                                setErrorMsg(
                                  `Booking ${bookingLabel} is already assigned to ${bk.assigned_collector_name || "this collector"}. Select a different collector to reassign.`
                                );
                                return;
                              }
                              const nextCollector = approvedCollectors.find(
                                (c) => c.id === chosenCollectorId
                              );
                              if (hasExistingCollector) {
                                setConfirmError("");
                                setPendingConfirm({
                                  bookingId: bk.id,
                                  title: `Reassign Collector for Booking ${bookingLabel}?`,
                                  message: `Reassign booking ${bookingLabel} from ${bk.assigned_collector_name || "the current collector"} to ${nextCollector?.full_name || "the selected collector"}? Previous collector GPS coordinates and acceptance status will be reset.`,
                                  confirmLabel: "Reassign Collector",
                                  loadingLabel: "Reassigning...",
                                  variant: "warning",
                                  payload: {
                                    status: "collector_assigned",
                                    collector_id: chosenCollectorId,
                                  },
                                });
                                return;
                              }
                              void handleBookingUpdate(bk.id, {
                                status: "collector_assigned",
                                collector_id: chosenCollectorId,
                              });
                            }}
                            className="rounded-lg border border-[#0F766E] px-3 py-1.5 text-xs font-bold text-[#0F766E] cursor-pointer disabled:opacity-50"
                          >
                            {hasExistingCollector ? "Reassign Collector" : "Assign Collector"}
                          </button>
                        </div>
                      )}

                      {canUploadReport && (
                        <label
                          className={`rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-800 ${
                            busy ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                          }`}
                        >
                          <span>
                            {uploadingReportBookingId === bk.id
                              ? "Uploading Report..."
                              : bk.report_record_id
                                ? "Replace Report (PDF/Image)"
                                : "Upload Secure Report (PDF/Image)"}
                          </span>
                          <input
                            type="file"
                            accept=".pdf,.jpg,.jpeg,.png,.webp"
                            disabled={busy}
                            className="sr-only"
                            onChange={(e) => {
                              const pickedFile = e.target.files?.[0] || null;
                              e.target.value = "";
                              void handleUploadReport(bk.id, pickedFile);
                            }}
                          />
                        </label>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}

        {!loading && activeTab === "tests" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <form
              onSubmit={handleSaveTest}
              className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
            >
              <h2 className="text-base font-extrabold text-slate-900">
                {editingTestId ? "Edit Diagnostic Test" : "Add Diagnostic Test"}
              </h2>
              <input
                type="text"
                required
                aria-label="Diagnostic Test Name"
                value={testName}
                onChange={(e) => setTestName(e.target.value)}
                placeholder="Test Name (e.g., Complete Blood Count) *"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  aria-label="Test Code"
                  value={testCode}
                  onChange={(e) => setTestCode(e.target.value)}
                  placeholder="Test Code (Optional)"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
                <input
                  type="text"
                  aria-label="Test Category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Category (Hematology)"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  aria-label="Sample Type"
                  value={sampleType}
                  onChange={(e) => setSampleType(e.target.value)}
                  placeholder="Sample (Blood/Urine)"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
                <input
                  type="number"
                  min={1}
                  aria-label="Turnaround Hours"
                  value={turnaroundHours}
                  onChange={(e) => setTurnaroundHours(e.target.value)}
                  placeholder="Hours (24)"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
              </div>
              <input
                type="number"
                required
                min={0.01}
                step="0.01"
                aria-label="Test Price in PKR"
                value={pricePkr}
                onChange={(e) => setPricePkr(e.target.value)}
                placeholder="Price (PKR) *"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <input
                type="text"
                aria-label="Preparation Notes"
                value={prepNotes}
                onChange={(e) => setPrepNotes(e.target.value)}
                placeholder="Preparation Notes (e.g., Fasting)"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={testAvailable}
                  onChange={(e) => setTestAvailable(e.target.checked)}
                />
                <span>Available for Patient Booking</span>
              </label>
              <div className="flex gap-2">
                {editingTestId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTestId(null);
                      setTestName("");
                      setTestCode("");
                      setCategory("");
                      setPricePkr("");
                      setPrepNotes("");
                      setTestAvailable(true);
                    }}
                    className="rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-bold text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={savingTest || !isLabApproved}
                  className="flex-1 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  {savingTest
                    ? "Saving..."
                    : editingTestId
                      ? "Update Test"
                      : "Save Laboratory Test"}
                </button>
              </div>
            </form>

            <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-base font-extrabold text-slate-900 mb-3">
                Published Diagnostic Tests
              </h2>
              {tests.length === 0 ? (
                <p className="text-xs sm:text-sm text-slate-500">No laboratory tests loaded.</p>
              ) : (
                <div className="space-y-2.5">
                  {tests.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900">
                          {t.test_name}
                          {!t.is_available && (
                            <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                              Unavailable
                            </span>
                          )}
                        </p>
                        <p className="text-slate-500">
                          {t.sample_type || "Standard"} • Turnaround: {t.turnaround_hours || 24}h
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-black text-[#0F766E]">
                          {formatCurrencyPkr(t.price_pkr)}
                        </span>
                        <button
                          type="button"
                          disabled={!isLabApproved}
                          onClick={() => {
                            setEditingTestId(t.id);
                            setTestName(t.test_name);
                            setTestCode(t.test_code || "");
                            setCategory(t.category || "");
                            setSampleType(t.sample_type || "Blood");
                            setTurnaroundHours(String(t.turnaround_hours || 24));
                            setPricePkr(String(t.price_pkr));
                            setPrepNotes(t.preparation_notes || "");
                            setTestAvailable(Boolean(t.is_available));
                          }}
                          className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={!isLabApproved}
                          onClick={() => void handleToggleTestAvailable(t)}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                            t.is_available
                              ? "border-amber-200 bg-amber-50 text-amber-800"
                              : "border-emerald-200 bg-emerald-50 text-emerald-800"
                          }`}
                        >
                          {t.is_available ? "Deactivate" : "Reactivate"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {!loading && activeTab === "branches" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <form
              onSubmit={handleCreateBranch}
              className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
            >
              <h2 className="text-base font-extrabold text-slate-900">
                Add Peshawar Lab Branch
              </h2>
              <input
                type="text"
                required
                aria-label="Branch Name"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="Branch Name (e.g., Hayatabad Phase 4 Collection Point) *"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <select
                value={branchAreaId}
                onChange={(e) => setBranchAreaId(e.target.value)}
                aria-label="Branch Peshawar locality"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:text-sm"
              >
                <option value="">Select Peshawar locality</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                aria-label="Complete Branch Street Address"
                value={branchAddress}
                onChange={(e) => setBranchAddress(e.target.value)}
                placeholder="Complete Branch Street Address *"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <input
                type="text"
                aria-label="Branch Contact Phone"
                value={branchPhone}
                onChange={(e) => setBranchPhone(e.target.value)}
                placeholder="Branch Contact Phone (Optional)"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={branchHomeCollection}
                  onChange={(e) => setBranchHomeCollection(e.target.checked)}
                />
                <span>Supports Home Sample Collection</span>
              </label>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowBranchMap((prev) => !prev)}
                  className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
                >
                  {showBranchMap
                    ? "Hide Branch Map Pin Picker"
                    : "Set Branch Map Coordinates (Optional)"}
                </button>
                {branchCoords && branchCoordsShared && (
                  <p className="text-[11px] font-semibold text-emerald-700">
                    Pin selected: {branchCoords.latitude.toFixed(5)},{" "}
                    {branchCoords.longitude.toFixed(5)}
                  </p>
                )}
                {showBranchMap && (
                  <LocationPinMap
                    mode="picker"
                    coordinates={branchCoords}
                    locationConsentGranted={branchCoordsShared}
                    onCoordinatesChange={(coords, consent) => {
                      setBranchCoords(coords);
                      setBranchCoordsShared(consent);
                    }}
                    onRevokeLocation={() => {
                      setBranchCoords(null);
                      setBranchCoordsShared(false);
                    }}
                  />
                )}
              </div>

              <button
                type="submit"
                disabled={savingBranch || !isLabApproved}
                className="w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
              >
                {savingBranch ? "Saving Branch..." : "Add Laboratory Branch"}
              </button>
            </form>

            <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-extrabold text-slate-900">
                  Active Peshawar Branches ({branches.length})
                </h2>
                <span className="text-[11px] text-slate-500">
                  Branch edit &amp; deactivation controls require a future backend endpoint.
                </span>
              </div>
              {branches.length === 0 ? (
                <p className="text-xs sm:text-sm text-slate-500">
                  No additional branches recorded yet. Use the form on the left to add Peshawar collection centers or lab branches.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {branches.map((br) => (
                    <div
                      key={br.id}
                      className="rounded-xl border border-slate-200 px-4 py-3 text-xs space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-extrabold text-slate-900">{br.branch_name}</p>
                        {br.home_collection_available && (
                          <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            Home Collection
                          </span>
                        )}
                      </div>
                      <p className="text-slate-600">
                        {br.address}
                        {br.area_name ? ` • ${br.area_name}` : ""}
                      </p>
                      <div className="flex flex-wrap gap-3 text-slate-500">
                        {br.phone && <span>Phone: {br.phone}</span>}
                        {br.latitude != null && br.longitude != null && (
                          <span>
                            GPS: {Number(br.latitude).toFixed(5)},{" "}
                            {Number(br.longitude).toFixed(5)}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {!loading && activeTab === "support" && (
          <MarketplaceComplaintSection
            actorRole="laboratory"
            idPrefix="lab-cmp"
            title="Report a Booking or Sample Collector Issue"
            subtitle="Submit a booking dispute or sample collector issue for Doctor Markaz Admin review."
            referenceHints={bookings.slice(0, 5).map((bk) => ({
              label: `Booking ${bk.booking_reference || bk.id}`,
              targetType: "booking" as const,
              targetId: bk.id,
            }))}
            onUnauthorized={() => router.push("/login?redirect=/laboratory-dashboard")}
          />
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ""}
        message={pendingConfirm?.message || ""}
        confirmLabel={pendingConfirm?.confirmLabel || "Confirm"}
        loadingLabel={pendingConfirm?.loadingLabel || "Updating..."}
        variant={pendingConfirm?.variant || "default"}
        loading={pendingConfirm ? updatingBookingId === pendingConfirm.bookingId : false}
        error={confirmError}
        onConfirm={handleConfirmBookingAction}
        onCancel={() => {
          if (updatingBookingId !== null) return;
          setConfirmError("");
          setPendingConfirm(null);
        }}
      />
    </main>
  );
}
