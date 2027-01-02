"use client";

import { FormEvent, Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { formatCurrencyPkr, getTodayString } from "@/lib/api";
import {
  getPatientPrescription,
  listPatientFamilyMembers,
  listPatientPrescriptions,
  type FamilyMember,
  type Prescription,
} from "@/lib/clinicalApi";
import {
  createLaboratoryBooking,
  fetchPeshawarAreas,
  getPatientDeliveryLocation,
  listPublicLaboratories,
  type Coordinates,
  type LaboratoryPartner,
  type LaboratoryTestListing,
  type PeshawarAreaOption,
} from "@/lib/marketplaceApi";
import { LocationPinMap } from "@/components/LocationPinMap";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";

function LaboratoryMarketplaceContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialSearch = searchParams.get("search") || "";
  const rxIdParam = Number(searchParams.get("rxId") || 0) || null;

  const [areas, setAreas] = useState<PeshawarAreaOption[]>([]);
  const [selectedArea, setSelectedArea] = useState("");
  const [searchTerm, setSearchTerm] = useState(initialSearch);
  const [homeCollectionOnly, setHomeCollectionOnly] = useState(false);

  const [laboratories, setLaboratories] = useState<LaboratoryPartner[]>([]);
  const [tests, setTests] = useState<LaboratoryTestListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [backendNotice, setBackendNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [linkedPrescription, setLinkedPrescription] = useState<Prescription | null>(null);
  const [patientPrescriptions, setPatientPrescriptions] = useState<Prescription[]>([]);
  const [selectedPrescriptionId, setSelectedPrescriptionId] = useState<string>(
    rxIdParam ? String(rxIdParam) : ""
  );
  const [prescriptionError, setPrescriptionError] = useState("");
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [hasPatientSession, setHasPatientSession] = useState(false);
  const [selectedFamilyMemberId, setSelectedFamilyMemberId] = useState("");
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [selectedTests, setSelectedTests] = useState<LaboratoryTestListing[]>([]);
  const [collectionMode, setCollectionMode] = useState<
    "home_sample_collection" | "lab_visit"
  >("home_sample_collection");
  const [preferredDate, setPreferredDate] = useState(getTodayString());
  const [preferredTimeSlot, setPreferredTimeSlot] = useState("09:00 AM - 11:00 AM");
  const [collectionAddress, setCollectionAddress] = useState("");
  const [collectionCoords, setCollectionCoords] = useState<Coordinates | null>(null);
  const [locationConsent, setLocationConsent] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [bookingNotice, setBookingNotice] = useState<{
    tone: "error" | "info" | "success";
    text: string;
  } | null>(null);

  const loadMarketplace = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setBackendNotice("");
    setErrorMsg("");

    const [areasRes, labsRes] = await Promise.all([
      fetchPeshawarAreas(signal),
      listPublicLaboratories({
        area: selectedArea || undefined,
        search: searchTerm.trim() || undefined,
        home_collection_only: homeCollectionOnly,
        signal,
      }),
    ]);

    if (signal?.aborted) return;

    if (areasRes.ok) {
      setAreas(areasRes.data.areas || []);
    }

    setLoading(false);
    if (!labsRes.ok) {
      if (labsRes.backendPending) {
        setBackendNotice(labsRes.message);
        setLaboratories([]);
        setTests([]);
        return;
      }
      setErrorMsg(labsRes.message);
      return;
    }

    setLaboratories(labsRes.data.laboratories || []);
    setTests(labsRes.data.tests || []);
  }, [selectedArea, searchTerm, homeCollectionOnly]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => loadMarketplace(controller.signal));
    return () => controller.abort();
  }, [loadMarketplace]);

  useEffect(() => {
    const token =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    const rawUser =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;
    if (!token) return;

    let isPatient = false;
    try {
      const parsed = rawUser ? (JSON.parse(rawUser) as { role?: string }) : null;
      isPatient = !parsed?.role || String(parsed.role).toLowerCase() === "patient";
    } catch {
      isPatient = false;
    }
    if (!isPatient) return;
    void Promise.resolve().then(() => setHasPatientSession(true));

    const controller = new AbortController();

    void listPatientFamilyMembers({ includeInactive: false, signal: controller.signal }).then(
      (res) => {
        if (!controller.signal.aborted && res.ok) {
          setFamilyMembers(res.data.members || []);
        }
      }
    );

    void listPatientPrescriptions({
      familyMemberScope: "all",
      limit: 50,
      offset: 0,
      signal: controller.signal,
    }).then((res) => {
      if (controller.signal.aborted) return;
      if (res.ok) {
        const eligible = (res.data.prescriptions || []).filter(
          (rx) => rx.status === "issued" || rx.status === "amended"
        );
        setPatientPrescriptions(eligible);
      } else if (!res.aborted && !res.unauthorized) {
        setPrescriptionError((prev) => prev || res.message);
      }
    });

    void getPatientDeliveryLocation(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok || !res.data.preference) return;
      const pref = res.data.preference;
      if (pref.address) {
        setCollectionAddress((prev) => prev || pref.address || "");
      }
      if (pref.consent_granted && pref.latitude !== null && pref.longitude !== null) {
        setCollectionCoords((prev) =>
          prev || { latitude: Number(pref.latitude), longitude: Number(pref.longitude) }
        );
        setLocationConsent(true);
      }
    });

    if (rxIdParam) {
      void getPatientPrescription(rxIdParam, controller.signal).then((res) => {
        if (controller.signal.aborted) return;
        if (!res.ok) {
          if (!res.aborted) {
            setPrescriptionError(res.message || `Unable to load linked Prescription #${rxIdParam}.`);
            setLinkedPrescription(null);
            setSelectedPrescriptionId("");
          }
          return;
        }
        if (res.data.prescription?.status === "voided") {
          setPrescriptionError(`Prescription #${rxIdParam} is voided and cannot be linked.`);
          setLinkedPrescription(null);
          setSelectedPrescriptionId("");
          return;
        }
        setPrescriptionError("");
        setLinkedPrescription(res.data.prescription || null);
        if (res.data.prescription?.id) {
          setSelectedPrescriptionId(String(res.data.prescription.id));
        }
      });
    }

    return () => controller.abort();
  }, [rxIdParam]);

  const activeLinkedPrescription =
    selectedPrescriptionId && Number(selectedPrescriptionId) > 0
      ? patientPrescriptions.find((p) => Number(p.id) === Number(selectedPrescriptionId)) ||
        (linkedPrescription && Number(linkedPrescription.id) === Number(selectedPrescriptionId)
          ? linkedPrescription
          : null)
      : null;

  const attachedPrescriptionId =
    selectedPrescriptionId && Number(selectedPrescriptionId) > 0
      ? Number(selectedPrescriptionId)
      : null;

  const toggleTestSelection = (testItem: LaboratoryTestListing) => {
    setBookingNotice(null);
    setSelectedTests((prev) => {
      if (prev.some((t) => t.id === testItem.id)) {
        return prev.filter((t) => t.id !== testItem.id);
      }
      if (prev.some((t) => t.laboratory_id !== testItem.laboratory_id)) {
        setSelectedBranchId("");
        setBookingNotice({
          tone: "info",
          text: `Selection switched to ${testItem.laboratory_name} (bookings apply to one laboratory per request).`,
        });
        return [testItem];
      }
      return [...prev, testItem];
    });
  };

  const selectedLab =
    selectedTests.length > 0
      ? laboratories.find((l) => l.id === selectedTests[0].laboratory_id) || null
      : null;
  const availableBranches = selectedLab?.branches || [];
  const homeCollectionSupported =
    selectedLab ? Boolean(selectedLab.home_collection_available) : true;
  const effectiveCollectionMode = !homeCollectionSupported ? "lab_visit" : collectionMode;
  const testsSubtotal = selectedTests.reduce((sum, item) => sum + item.price_pkr, 0);
  const collectionFee =
    effectiveCollectionMode === "home_sample_collection" && selectedTests.length > 0
      ? selectedLab?.home_collection_fee_pkr ??
        selectedTests[0].home_collection_fee_pkr ??
        0
      : 0;

  const buildLoginRedirectHref = useCallback(() => {
    const qs = new URLSearchParams();
    const activeSearch = searchTerm.trim();
    if (activeSearch) {
      qs.set("search", activeSearch);
    }
    const activeRxId = attachedPrescriptionId || rxIdParam;
    if (activeRxId && activeRxId > 0) {
      qs.set("rxId", String(activeRxId));
    }
    const query = qs.toString();
    return `/login?redirect=${encodeURIComponent(`/laboratories${query ? `?${query}` : ""}`)}`;
  }, [attachedPrescriptionId, rxIdParam, searchTerm]);

  const handleBookTests = async (e: FormEvent) => {
    e.preventDefault();
    setBookingNotice(null);

    const token =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    if (!token) {
      router.push(buildLoginRedirectHref());
      return;
    }

    if (selectedTests.length === 0) {
      setBookingNotice({
        tone: "error",
        text: "Select at least one laboratory test to book.",
      });
      return;
    }

    if (
      effectiveCollectionMode === "home_sample_collection" &&
      collectionAddress.trim().length < 5
    ) {
      setBookingNotice({
        tone: "error",
        text: "Enter a Peshawar home address for sample collection.",
      });
      return;
    }

    setSubmitting(true);
    const res = await createLaboratoryBooking({
      laboratory_id: selectedTests[0].laboratory_id,
      branch_id: selectedBranchId ? Number(selectedBranchId) : null,
      family_member_id: selectedFamilyMemberId ? Number(selectedFamilyMemberId) : null,
      prescription_id: attachedPrescriptionId,
      collection_mode: effectiveCollectionMode,
      preferred_date: preferredDate,
      preferred_time_slot: preferredTimeSlot,
      collection_address:
        effectiveCollectionMode === "home_sample_collection"
          ? collectionAddress.trim()
          : undefined,
      collection_latitude:
        effectiveCollectionMode === "home_sample_collection" &&
        locationConsent &&
        collectionCoords
          ? collectionCoords.latitude
          : null,
      collection_longitude:
        effectiveCollectionMode === "home_sample_collection" &&
        locationConsent &&
        collectionCoords
          ? collectionCoords.longitude
          : null,
      location_sharing_enabled:
        effectiveCollectionMode === "home_sample_collection" &&
        locationConsent &&
        Boolean(collectionCoords),
      test_listing_ids: selectedTests.map((t) => t.id),
    });
    setSubmitting(false);

    if (!res.ok) {
      if (res.unauthorized) {
        router.push(buildLoginRedirectHref());
        return;
      }
      setBookingNotice({
        tone: res.backendPending ? "info" : "error",
        text: res.message,
      });
      return;
    }

    setSelectedTests([]);
    setSelectedBranchId("");
    setSelectedFamilyMemberId("");
    setBookingNotice({
      tone: "success",
      text: res.data.message || "Laboratory test booking submitted.",
    });
  };

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      <MarketplaceNavbar />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <section className="rounded-3xl bg-gradient-to-br from-[#0F766E] to-[#115E59] p-6 sm:p-8 text-white shadow-lg">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider">
                Peshawar Diagnostic Laboratory Marketplace
              </span>
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
                Compare Diagnostic Tests &amp; Book Home Sample Collection
              </h1>
              <p className="text-xs sm:text-sm text-teal-100">
                Compare lab test prices, turnaround times, Peshawar branches, and home sample collection across admin-verified diagnostic laboratories.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5 shrink-0">
              <Link
                href="/laboratory/register"
                className="inline-flex items-center justify-center rounded-xl bg-white text-[#0F766E] hover:bg-teal-50 px-4 py-2.5 text-xs sm:text-sm font-bold shadow-sm min-h-[42px]"
              >
                Register Your Laboratory
              </Link>
              <Link
                href="/laboratory-dashboard"
                className="inline-flex items-center justify-center rounded-xl border border-white/40 bg-white/10 hover:bg-white/20 px-4 py-2.5 text-xs sm:text-sm font-bold text-white min-h-[42px]"
              >
                Laboratory Dashboard
              </Link>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
            <div className="sm:col-span-2 lg:col-span-5">
              <label htmlFor="lab-search-input" className="sr-only">
                Search laboratory test
              </label>
              <input
                id="lab-search-input"
                name="testSearch"
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search test (CBC, HbA1c, Lipid Profile, LFT)"
                className="w-full rounded-xl bg-white text-slate-900 px-4 py-3 text-sm font-medium focus:outline-none"
              />
            </div>
            <div className="lg:col-span-4">
              <label htmlFor="lab-area-select" className="sr-only">
                Filter by Peshawar area
              </label>
              <select
                id="lab-area-select"
                name="peshawarArea"
                value={selectedArea}
                onChange={(e) => setSelectedArea(e.target.value)}
                className="w-full rounded-xl bg-white text-slate-900 px-3.5 py-3 text-sm font-medium focus:outline-none"
              >
                <option value="">All Peshawar Areas</option>
                {areas.map((a) => (
                  <option key={a.id} value={a.name}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <label
              htmlFor="lab-home-collection"
              className="lg:col-span-3 inline-flex items-center justify-center gap-2 rounded-xl bg-white/15 border border-white/30 px-3 py-2.5 text-xs font-bold cursor-pointer"
            >
              <input
                id="lab-home-collection"
                name="homeCollectionOnly"
                type="checkbox"
                checked={homeCollectionOnly}
                onChange={(e) => setHomeCollectionOnly(e.target.checked)}
              />
              <span>Home Collection Only</span>
            </label>
          </div>
        </section>

        {prescriptionError && (
          <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
            {prescriptionError}
          </div>
        )}

        {activeLinkedPrescription && (
          <section className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-4 sm:p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs sm:text-sm font-extrabold text-indigo-900">
                Linked Prescription #{activeLinkedPrescription.id} — {activeLinkedPrescription.doctor_name_snapshot} (Read-Only Reference)
              </p>
              <span className="rounded-full bg-white border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-indigo-900">
                Status: {activeLinkedPrescription.status}
              </span>
            </div>
            {(activeLinkedPrescription.family_member_name || activeLinkedPrescription.diagnosis) && (
              <p className="text-xs text-indigo-900/90">
                {activeLinkedPrescription.family_member_name
                  ? `Patient: ${activeLinkedPrescription.family_member_name}`
                  : `Patient: ${activeLinkedPrescription.patient_name_snapshot}`}
                {activeLinkedPrescription.diagnosis
                  ? ` • Diagnosis: ${activeLinkedPrescription.diagnosis}`
                  : ""}
              </p>
            )}
            {Array.isArray(activeLinkedPrescription.prescribed_tests) &&
            activeLinkedPrescription.prescribed_tests.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {activeLinkedPrescription.prescribed_tests.map((t, idx) => {
                  const testName = typeof t === "string" ? t : t.test_name;
                  return (
                    <button
                      key={`rx-test-${idx}`}
                      type="button"
                      onClick={() => setSearchTerm(testName)}
                      className="rounded-xl border border-indigo-300 bg-white hover:bg-indigo-100/60 px-3 py-1.5 text-xs font-bold text-indigo-900 cursor-pointer"
                    >
                      Search: {testName}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-indigo-800">
                No structured diagnostic test items were listed on this prescription.
              </p>
            )}
          </section>
        )}

        {backendNotice && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-xs sm:text-sm text-amber-950 space-y-1">
            <p className="font-extrabold">Laboratory Marketplace Backend Integration Pending</p>
            <p>{backendNotice}</p>
            <p className="text-xs text-amber-800">
              No synthetic laboratories, test prices, or fake sample-collection bookings are displayed.
            </p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <section className="lg:col-span-2 space-y-4">
            <h2 className="text-lg font-extrabold text-slate-900">
              Laboratory Test Comparison ({tests.length})
            </h2>

            {loading ? (
              <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
                <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
                <p className="text-xs font-semibold text-slate-600">Loading verified laboratories...</p>
              </div>
            ) : tests.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
                <p className="text-base font-bold text-slate-800">No diagnostic tests available</p>
                <p className="text-xs sm:text-sm text-slate-500">
                  No verified Peshawar diagnostic laboratories match your current filters yet. Try clearing filters or check back soon.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {tests.map((testItem) => {
                  const isSelected = selectedTests.some((t) => t.id === testItem.id);
                  return (
                    <article
                      key={testItem.id}
                      className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3 shadow-2xs flex flex-col justify-between"
                    >
                      <div className="space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                            {testItem.test_name}
                          </h3>
                          <span className="text-sm font-black text-[#0F766E] shrink-0">
                            {formatCurrencyPkr(testItem.price_pkr)}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-slate-700">
                          {testItem.laboratory_name}
                          {testItem.laboratory_area ? ` • ${testItem.laboratory_area}` : ""}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {testItem.sample_type ? `Sample: ${testItem.sample_type}` : "Standard Sample"}
                          {testItem.turnaround_hours ? ` • Report in ${testItem.turnaround_hours}h` : ""}
                        </p>
                        {testItem.home_collection_available && (
                          <span className="inline-flex rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            Home Sample Collection
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleTestSelection(testItem)}
                        className={`w-full rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                          isSelected
                            ? "border border-[#0F766E] bg-teal-50 text-[#0F766E]"
                            : "bg-[#0F766E] hover:bg-[#115E59] text-white"
                        }`}
                      >
                        {isSelected ? "Selected ✓" : "Select Test"}
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <aside className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-4">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
              Lab Test Booking &amp; Sample Collection
            </h2>

            {selectedTests.length === 0 ? (
              <p className="text-xs text-slate-500">
                Select one or more diagnostic tests from a verified Peshawar laboratory to schedule a visit or home sample collection.
              </p>
            ) : (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1.5">
                {selectedTests.map((t) => (
                  <div key={t.id} className="flex justify-between gap-2">
                    <span className="font-semibold text-slate-800">{t.test_name}</span>
                    <strong>{formatCurrencyPkr(t.price_pkr)}</strong>
                  </div>
                ))}
                <div className="flex justify-between pt-1 border-t border-slate-200">
                  <span>Home Collection Fee</span>
                  <strong>{formatCurrencyPkr(collectionFee)}</strong>
                </div>
                <div className="flex justify-between text-sm font-black text-[#0F766E]">
                  <span>Estimated Total</span>
                  <span>{formatCurrencyPkr(testsSubtotal + collectionFee)}</span>
                </div>
              </div>
            )}

            <form onSubmit={handleBookTests} className="space-y-3">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  disabled={!homeCollectionSupported}
                  onClick={() => setCollectionMode("home_sample_collection")}
                  className={`rounded-xl border px-3 py-2 font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    effectiveCollectionMode === "home_sample_collection"
                      ? "border-[#0F766E] bg-teal-50 text-[#0F766E]"
                      : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  Home Collection
                </button>
                <button
                  type="button"
                  onClick={() => setCollectionMode("lab_visit")}
                  className={`rounded-xl border px-3 py-2 font-bold cursor-pointer ${
                    effectiveCollectionMode === "lab_visit"
                      ? "border-[#0F766E] bg-teal-50 text-[#0F766E]"
                      : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  Visit Lab Branch
                </button>
              </div>
              {!homeCollectionSupported && (
                <p className="text-[11px] font-semibold text-amber-800">
                  This laboratory supports in-branch visits only.
                </p>
              )}

              {availableBranches.length > 0 && (
                <div>
                  <label htmlFor="lab-branch" className="block text-xs font-bold text-slate-700 mb-1">
                    Verified Laboratory Branch (Optional)
                  </label>
                  <select
                    id="lab-branch"
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="">Main / Any Verified Branch</option>
                    {availableBranches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.branch_name}
                        {br.area_name ? ` (${br.area_name})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="lab-rx-select" className="block text-xs font-bold text-slate-700 mb-1">
                  Doctor Prescription (Optional)
                </label>
                <select
                  id="lab-rx-select"
                  value={selectedPrescriptionId}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setSelectedPrescriptionId(nextVal);
                    if (!nextVal) {
                      setLinkedPrescription(null);
                    }
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
                >
                  <option value="">
                    {patientPrescriptions.length > 0
                      ? "No prescription attached"
                      : hasPatientSession
                        ? "No active prescriptions found"
                        : "Sign in as a patient to attach a prescription"}
                  </option>
                  {patientPrescriptions.map((rx) => {
                    const testNames = Array.isArray(rx.prescribed_tests)
                      ? rx.prescribed_tests
                          .map((item) => (typeof item === "string" ? item : item.test_name))
                          .filter(Boolean)
                          .join(", ")
                      : "";
                    return (
                      <option key={rx.id} value={rx.id}>
                        Rx #{rx.id} — {rx.doctor_name_snapshot} (
                        {testNames || "No structured lab tests"})
                      </option>
                    );
                  })}
                  {linkedPrescription &&
                    !patientPrescriptions.some((p) => Number(p.id) === Number(linkedPrescription.id)) && (
                      <option value={linkedPrescription.id}>
                        Rx #{linkedPrescription.id} — {linkedPrescription.doctor_name_snapshot}
                      </option>
                    )}
                </select>
              </div>

              {familyMembers.length > 0 && (
                <div>
                  <label htmlFor="lab-family" className="block text-xs font-bold text-slate-700 mb-1">
                    Booking For
                  </label>
                  <select
                    id="lab-family"
                    value={selectedFamilyMemberId}
                    onChange={(e) => setSelectedFamilyMemberId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="">Self (Primary Patient Account)</option>
                    {familyMembers.map((fm) => {
                      const eligible = fm.is_active && fm.can_book_appointments && fm.consent_confirmed;
                      return (
                        <option key={fm.id} value={fm.id} disabled={!eligible}>
                          {fm.full_name} ({fm.relationship})
                          {!eligible ? " — Consent/booking permission required" : ""}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label htmlFor="lab-date" className="block text-xs font-bold text-slate-700 mb-1">
                    Preferred Date
                  </label>
                  <input
                    id="lab-date"
                    type="date"
                    min={getTodayString()}
                    value={preferredDate}
                    onChange={(e) => setPreferredDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="lab-slot" className="block text-xs font-bold text-slate-700 mb-1">
                    Time Window
                  </label>
                  <select
                    id="lab-slot"
                    value={preferredTimeSlot}
                    onChange={(e) => setPreferredTimeSlot(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="08:00 AM - 10:00 AM">08:00 AM - 10:00 AM</option>
                    <option value="09:00 AM - 11:00 AM">09:00 AM - 11:00 AM</option>
                    <option value="12:00 PM - 03:00 PM">12:00 PM - 03:00 PM</option>
                    <option value="04:00 PM - 07:00 PM">04:00 PM - 07:00 PM</option>
                  </select>
                </div>
              </div>

              {effectiveCollectionMode === "home_sample_collection" && (
                <LocationPinMap
                  mode="picker"
                  coordinates={collectionCoords}
                  locationConsentGranted={locationConsent}
                  address={collectionAddress}
                  onAddressChange={setCollectionAddress}
                  onCoordinatesChange={(coords, consent) => {
                    setCollectionCoords(coords);
                    setLocationConsent(consent);
                  }}
                  onRevokeLocation={() => {
                    setCollectionCoords(null);
                    setLocationConsent(false);
                  }}
                />
              )}

              {bookingNotice && (
                <div
                  role={bookingNotice.tone === "error" ? "alert" : "status"}
                  className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                    bookingNotice.tone === "error"
                      ? "border-rose-200 bg-rose-50 text-rose-800"
                      : bookingNotice.tone === "success"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-amber-200 bg-amber-50 text-amber-900"
                  }`}
                >
                  {bookingNotice.text}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || selectedTests.length === 0}
                className="w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 px-4 py-3 text-xs sm:text-sm font-bold text-white cursor-pointer"
              >
                {submitting ? "Submitting Booking..." : "Request Lab Booking"}
              </button>
            </form>
          </aside>
        </div>
      </div>
    </main>
  );
}

export default function LaboratoriesMarketplacePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#F8FAFC]" />}>
      <LaboratoryMarketplaceContent />
    </Suspense>
  );
}
