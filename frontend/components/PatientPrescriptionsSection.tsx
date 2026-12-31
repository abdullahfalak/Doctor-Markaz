"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatDate } from "@/lib/api";
import {
  formatPktDateTime,
  getPatientPrescriptionVersions,
  listPatientPrescriptions,
  type FamilyMember,
  type Prescription,
  type PrescriptionVersion,
} from "@/lib/clinicalApi";
import { PrescriptionVersionHistoryPanel } from "./PrescriptionVersionHistoryPanel";

export function PatientPrescriptionsSection({
  familyMembers,
  onUnauthorized,
}: {
  familyMembers: FamilyMember[];
  onUnauthorized: (reason?: string) => void;
}) {
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [totalPrescriptions, setTotalPrescriptions] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [scopeFilter, setScopeFilter] = useState("all");

  // Expanded detail & history inspection state
  const [expandedDetailIds, setExpandedDetailIds] = useState<Record<number, boolean>>({});
  const [selectedRxId, setSelectedRxId] = useState<number | null>(null);
  const [versions, setVersions] = useState<PrescriptionVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState("");
  const listAbortRef = useRef<AbortController | null>(null);
  const versionsAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      versionsAbortRef.current?.abort();
    };
  }, []);

  const loadPrescriptions = useCallback(
    async (offset = 0, append = false) => {
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError("");
      const filters: {
        familyMemberScope: "all" | "self" | "member";
        familyMemberId?: number;
        limit?: number;
        offset?: number;
        signal?: AbortSignal;
      } = {
        familyMemberScope:
          scopeFilter === "self"
            ? "self"
            : scopeFilter.startsWith("member:")
              ? "member"
              : "all",
        limit: 25,
        offset,
        signal: controller.signal,
      };
      if (scopeFilter.startsWith("member:")) {
        filters.familyMemberId = Number(scopeFilter.replace("member:", ""));
      }

      const res = await listPatientPrescriptions(filters);
      if (controller.signal.aborted || (!res.ok && res.aborted)) {
        return;
      }
      setLoading(false);
      setLoadingMore(false);
      if (!res.ok) {
        if (res.unauthorized) {
          onUnauthorized(res.message);
          return;
        }
        setError(res.message);
        return;
      }
      const fetched = res.data.prescriptions || [];
      setTotalPrescriptions(Number(res.data.total ?? fetched.length) || 0);
      setPrescriptions((prev) => (append ? [...prev, ...fetched] : fetched));
    },
    [scopeFilter, onUnauthorized]
  );

  useEffect(() => {
    void Promise.resolve().then(() => loadPrescriptions());
    return () => {
      listAbortRef.current?.abort();
    };
  }, [loadPrescriptions]);

  const handleOpenHistory = async (rxId: number) => {
    if (selectedRxId === rxId) {
      versionsAbortRef.current?.abort();
      setSelectedRxId(null);
      setVersions([]);
      setVersionsError("");
      setVersionsLoading(false);
      return;
    }

    versionsAbortRef.current?.abort();
    const controller = new AbortController();
    versionsAbortRef.current = controller;

    setSelectedRxId(rxId);
    setVersions([]);
    setVersionsError("");
    setVersionsLoading(true);

    const res = await getPatientPrescriptionVersions(rxId, controller.signal);
    if (controller.signal.aborted || (!res.ok && res.aborted)) {
      return;
    }
    setVersionsLoading(false);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setVersionsError(res.message);
      return;
    }
    setVersions(res.data.versions || []);
  };

  return (
    <section className="space-y-5" aria-labelledby="patient-rx-heading">
      <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-2xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 id="patient-rx-heading" className="text-lg sm:text-xl font-extrabold text-[#1E293B]">
            Prescriptions &amp; History
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            View issued prescriptions from your consultations, inspect read-only version changes, review prescribed medicines &amp; laboratory tests, and print or save official copies as PDF.
          </p>
          <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-[#0F766E]">
            Original Doctor Prescription Protected • Pharmacies &amp; Laboratories Cannot Modify Prescriptions
          </p>
        </div>

        <div className="min-w-[210px]">
          <label
            htmlFor="rx-scope-filter"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Filter by Profile
          </label>
          <select
            id="rx-scope-filter"
            value={scopeFilter}
            onChange={(e) => {
              setScopeFilter(e.target.value);
              setSelectedRxId(null);
              setVersions([]);
            }}
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-800 focus:border-[#0F766E] focus:outline-none"
          >
            <option value="all">All Profiles (Myself &amp; Family)</option>
            <option value="self">Myself Only</option>
            {familyMembers.map((m) => (
              <option key={m.id} value={`member:${m.id}`}>
                {m.full_name} ({m.relationship}
                {m.is_active ? "" : " - Deactivated"})
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800 flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadPrescriptions()}
            className="rounded-lg bg-rose-700 hover:bg-rose-800 px-3 py-1.5 text-xs font-bold text-white cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-3xl border border-slate-200/80 bg-white p-10 text-center">
          <div className="mx-auto mb-3 h-9 w-9 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
          <p className="text-xs sm:text-sm font-semibold text-slate-600">
            Loading prescriptions...
          </p>
        </div>
      ) : prescriptions.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-base font-bold text-slate-800">No prescriptions available</p>
          <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-md mx-auto">
            Prescriptions issued during confirmed or completed appointments for you and your family members will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {prescriptions.map((rx) => {
            const isExpanded = selectedRxId === rx.id;
            return (
              <article
                key={rx.id}
                className="rounded-2xl border border-slate-200/90 bg-white p-5 sm:p-6 shadow-2xs space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                          rx.status === "voided"
                            ? "bg-rose-50 border-rose-200 text-rose-800"
                            : rx.status === "amended"
                              ? "bg-amber-50 border-amber-200 text-amber-800"
                              : "bg-emerald-50 border-emerald-200 text-emerald-800"
                        }`}
                      >
                        {rx.status}
                      </span>
                      <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                        For: {rx.family_member_name || rx.patient_name_snapshot}
                        {rx.family_member_relationship ? ` (${rx.family_member_relationship})` : ""}
                      </span>
                      {rx.appointment_date && (
                        <span className="text-xs text-slate-500">
                          Visit: {formatDate(rx.appointment_date)}
                        </span>
                      )}
                    </div>

                    <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                      {rx.diagnosis || "Consultation Prescription"}
                    </h3>
                    <p className="text-xs text-[#0F766E] font-semibold mt-0.5">
                      {rx.doctor_name_snapshot}
                      {rx.doctor_pmdc_snapshot ? ` • PMDC: ${rx.doctor_pmdc_snapshot}` : ""}
                      {rx.clinic_name_snapshot ? ` • ${rx.clinic_name_snapshot}` : ""}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Issued: {formatPktDateTime(rx.issued_at || rx.created_at)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedDetailIds((prev) => ({
                          ...prev,
                          [rx.id]: !prev[rx.id],
                        }))
                      }
                      aria-expanded={Boolean(expandedDetailIds[rx.id])}
                      className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-800 cursor-pointer min-h-[40px]"
                    >
                      {expandedDetailIds[rx.id] ? "Hide Details" : "View Details"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenHistory(rx.id)}
                      className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2 text-xs font-bold text-slate-800 cursor-pointer min-h-[40px]"
                    >
                      {isExpanded ? "Hide History" : "Version History"}
                    </button>
                    <Link
                      href={`/prescriptions/${rx.id}`}
                      className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2 text-xs font-bold text-white shadow-2xs transition min-h-[40px]"
                    >
                      PDF / Print
                    </Link>
                  </div>
                </div>

                {/* Current Medicines Summary */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Current Medicines ({rx.items?.length || 0})
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {(rx.items || []).map((item, idx) => (
                      <div
                        key={`${rx.id}-item-${idx}`}
                        className="rounded-lg bg-white border border-slate-200/80 px-3 py-2"
                      >
                        <p className="font-bold text-slate-900">
                          {item.medicine_name}
                          {item.strength ? ` • ${item.strength}` : ""} ({item.dosage})
                          {item.route ? (
                            <span className="ml-1.5 text-[10px] font-semibold text-slate-500 capitalize">
                              [{item.route}]
                            </span>
                          ) : null}
                        </p>
                        <p className="text-[11px] text-slate-600">
                          Dosage/Strength: {item.strength || item.dosage} • Frequency: {item.frequency} • Duration: {item.duration}
                          {item.timing_instruction ? ` • ${item.timing_instruction}` : ""}
                        </p>
                        {item.notes && (
                          <p className="text-[11px] text-slate-500 mt-0.5">{item.notes}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Prescribed Laboratory Tests (Separated from Medicines) */}
                <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-900">
                      Prescribed Laboratory Tests ({Array.isArray(rx.prescribed_tests) ? rx.prescribed_tests.length : 0})
                    </p>
                    {rx.status !== "voided" && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/pharmacies?rxId=${rx.id}`}
                          className="rounded-lg border border-teal-200 bg-white hover:bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-[#0F766E] transition"
                        >
                          Order Medicines →
                        </Link>
                        <Link
                          href={`/laboratories?rxId=${rx.id}`}
                          className="rounded-lg border border-indigo-200 bg-white hover:bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 transition"
                        >
                          Book Lab Tests →
                        </Link>
                      </div>
                    )}
                  </div>
                  {Array.isArray(rx.prescribed_tests) && rx.prescribed_tests.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {rx.prescribed_tests.map((testEntry, tIdx) => {
                        const testName =
                          typeof testEntry === "string" ? testEntry : testEntry.test_name;
                        const testNotes =
                          typeof testEntry === "string" ? null : testEntry.notes;
                        return (
                          <div
                            key={`${rx.id}-lab-${tIdx}`}
                            className="rounded-lg bg-white border border-indigo-200/80 px-3 py-2"
                          >
                            <p className="font-bold text-slate-900">{testName}</p>
                            {testNotes && (
                              <p className="text-[11px] text-slate-600 mt-0.5">{testNotes}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-600">
                      No separate structured laboratory tests recorded on this prescription. Refer to General Instructions below if your doctor noted diagnostic tests.
                    </p>
                  )}
                </div>

                {expandedDetailIds[rx.id] && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-2 text-xs">
                    <p className="font-bold text-slate-800">
                      Prescribing Doctor: {rx.doctor_name_snapshot}
                      {rx.doctor_qualification_snapshot
                        ? ` (${rx.doctor_qualification_snapshot})`
                        : ""}
                      {rx.doctor_pmdc_snapshot ? ` • PMDC: ${rx.doctor_pmdc_snapshot}` : ""}
                    </p>
                    {rx.clinic_address_snapshot && (
                      <p className="text-slate-600">Clinic Address: {rx.clinic_address_snapshot}</p>
                    )}
                    {rx.chief_complaint && (
                      <p className="text-slate-700">
                        <strong className="text-slate-900">Chief Complaint: </strong>
                        {rx.chief_complaint}
                      </p>
                    )}
                    {rx.diagnosis && (
                      <p className="text-slate-700">
                        <strong className="text-slate-900">Diagnosis: </strong>
                        {rx.diagnosis}
                      </p>
                    )}
                    {Object.entries(rx.vitals_json || {}).some(
                      ([, val]) => val !== null && val !== undefined && String(val).trim() !== ""
                    ) && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {Object.entries(rx.vitals_json || {})
                          .filter(
                            ([, val]) =>
                              val !== null && val !== undefined && String(val).trim() !== ""
                          )
                          .map(([k, val]) => (
                            <span
                              key={`${rx.id}-v-${k}`}
                              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                            >
                              {k}: {String(val)}
                            </span>
                          ))}
                      </div>
                    )}
                    {rx.clinical_notes && (
                      <p className="text-slate-700 whitespace-pre-line">
                        <strong className="text-slate-900">Clinical Notes: </strong>
                        {rx.clinical_notes}
                      </p>
                    )}
                    {rx.general_instructions && (
                      <p className="text-slate-700 whitespace-pre-line">
                        <strong className="text-slate-900">General Instructions: </strong>
                        {rx.general_instructions}
                      </p>
                    )}
                  </div>
                )}

                {rx.follow_up_date && (
                  <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <p className="font-semibold text-[#0F766E]">
                      Recommended Follow-up Date: {formatDate(rx.follow_up_date)} (PKT)
                    </p>
                    {rx.status !== "voided" && (
                      <Link
                        href={`/doctor/${rx.doctor_id}/book?date=${rx.follow_up_date}`}
                        className="inline-flex items-center justify-center rounded-lg border border-[#0F766E] bg-white hover:bg-teal-50 px-3 py-1.5 text-xs font-bold text-[#0F766E] transition"
                      >
                        Book Follow-up Appointment →
                      </Link>
                    )}
                  </div>
                )}

                {isExpanded && (
                  <div className="pt-2 border-t border-slate-100">
                    <PrescriptionVersionHistoryPanel
                      prescriptionId={rx.id}
                      versions={versions}
                      loading={versionsLoading}
                      error={versionsError}
                      onRetry={() => {
                        setSelectedRxId(null);
                        void handleOpenHistory(rx.id);
                      }}
                    />
                  </div>
                )}
              </article>
            );
          })}
          {prescriptions.length < totalPrescriptions && (
            <div className="pt-2 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadPrescriptions(prescriptions.length, true)}
                className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-5 py-2.5 text-xs font-bold text-slate-800 cursor-pointer disabled:opacity-50 min-h-[42px]"
              >
                {loadingMore
                  ? "Loading More Prescriptions..."
                  : `Load More Prescriptions (${prescriptions.length} of ${totalPrescriptions})`}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
