"use client";

import { useState } from "react";
import Link from "next/link";
import { formatDate } from "@/lib/api";
import {
  formatPktDateTime,
  type PrescriptionVersion,
} from "@/lib/clinicalApi";

function getChangeBadgeStyle(changeType: string) {
  switch (changeType) {
    case "issued":
      return {
        label: "Original Issued",
        className: "bg-emerald-100 text-emerald-800 border-emerald-200",
      };
    case "voided":
      return {
        label: "Voided",
        className: "bg-rose-100 text-rose-800 border-rose-200",
      };
    case "amended":
    default:
      return {
        label: "Amended Version",
        className: "bg-amber-100 text-amber-800 border-amber-200",
      };
  }
}

export function PrescriptionVersionHistoryPanel({
  prescriptionId,
  versions,
  loading = false,
  error = "",
  onRetry,
  showPrintButton = true,
}: {
  prescriptionId: number;
  versions: PrescriptionVersion[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  showPrintButton?: boolean;
}) {
  // Default latest version expanded while older versions are one-tap expandable
  const sortedVersions = [...versions].sort(
    (a, b) => a.version_number - b.version_number
  );
  const latestVersionNumber =
    sortedVersions.length > 0
      ? sortedVersions[sortedVersions.length - 1].version_number
      : null;

  const [expandedMap, setExpandedMap] = useState<Record<number, boolean>>({});

  const toggleVersion = (verNum: number) => {
    setExpandedMap((prev) => ({
      ...prev,
      [verNum]: !(prev[verNum] ?? verNum === latestVersionNumber),
    }));
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <div className="mx-auto mb-3 h-7 w-7 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
        <p className="text-xs font-semibold text-slate-600">
          Loading prescription version history...
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <span className="font-semibold">{error}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-xl bg-rose-700 hover:bg-rose-800 px-3.5 py-2 text-xs font-bold text-white cursor-pointer shrink-0"
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  if (sortedVersions.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
        No recorded versions found for this prescription yet.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-teal-100 bg-teal-50/50 px-4 py-3">
        <div>
          <p className="text-xs font-extrabold text-[#0F766E]">
            Immutable Version Timeline ({sortedVersions.length} version
            {sortedVersions.length === 1 ? "" : "s"})
          </p>
          <p className="text-[11px] text-slate-600">
            Historical prescription versions are read-only and cannot be edited or deleted.
          </p>
        </div>
        {showPrintButton && (
          <Link
            href={`/prescriptions/${prescriptionId}`}
            className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2 text-xs font-bold text-white shadow-2xs transition min-h-[40px]"
          >
            Print / Save PDF
          </Link>
        )}
      </div>

      <div className="space-y-3">
        {sortedVersions.map((ver) => {
          const isLatest = ver.version_number === latestVersionNumber;
          const isExpanded = expandedMap[ver.version_number] ?? isLatest;
          const badge = getChangeBadgeStyle(ver.change_type);
          const vitalEntries = Object.entries(ver.vitals_json || {}).filter(
            ([, val]) => val !== null && val !== undefined && String(val).trim() !== ""
          );

          return (
            <article
              key={`${ver.prescription_id}-v${ver.version_number}`}
              className={`rounded-2xl border bg-white overflow-hidden transition ${
                isLatest ? "border-[#0F766E]/60 shadow-xs" : "border-slate-200"
              }`}
            >
              <button
                type="button"
                onClick={() => toggleVersion(ver.version_number)}
                aria-expanded={isExpanded}
                className="w-full px-4 py-3.5 text-left flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 hover:bg-slate-50/70 transition cursor-pointer"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-black text-white">
                    Version #{ver.version_number}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                  {isLatest ? (
                    <span className="inline-flex items-center rounded-full bg-teal-600 px-2.5 py-0.5 text-[10px] font-bold text-white uppercase tracking-wider">
                      Current Latest
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[10px] font-bold text-slate-600 uppercase tracking-wider">
                      Historical (Read-Only)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-500">
                  <span>{formatPktDateTime(ver.created_at)}</span>
                  <span className="font-bold text-[#0F766E]">
                    {isExpanded ? "Hide ▲" : "Inspect ▼"}
                  </span>
                </div>
              </button>

              {isExpanded && (
                <div className="border-t border-slate-100 p-4 sm:p-5 space-y-4 bg-slate-50/40">
                  {ver.amendment_reason && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                      <span className="font-bold">Amendment Reason: </span>
                      <span>{ver.amendment_reason}</span>
                    </div>
                  )}

                  {/* Doctor & Patient Snapshots */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-slate-200 bg-white p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                        Prescribing Doctor Snapshot
                      </p>
                      <p className="font-bold text-slate-900">
                        {ver.doctor_snapshot.doctor_name}
                      </p>
                      {ver.doctor_snapshot.doctor_qualification && (
                        <p className="text-slate-600">
                          {ver.doctor_snapshot.doctor_qualification}
                        </p>
                      )}
                      {ver.doctor_snapshot.doctor_pmdc && (
                        <p className="text-slate-600">
                          PMDC: {ver.doctor_snapshot.doctor_pmdc}
                        </p>
                      )}
                      {ver.doctor_snapshot.clinic_name && (
                        <p className="text-slate-500 mt-0.5">
                          {ver.doctor_snapshot.clinic_name}
                        </p>
                      )}
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                        Patient Snapshot
                      </p>
                      <p className="font-bold text-slate-900">
                        {ver.patient_snapshot.patient_name}
                      </p>
                      <p className="text-slate-600">
                        {ver.patient_snapshot.patient_age_years !== null
                          ? `Age: ${ver.patient_snapshot.patient_age_years} yrs`
                          : "Age: Not recorded"}
                        {ver.patient_snapshot.patient_gender
                          ? ` • ${ver.patient_snapshot.patient_gender}`
                          : ""}
                      </p>
                      <p className="text-slate-500 mt-0.5 capitalize">
                        Status: {ver.status}
                      </p>
                    </div>
                  </div>

                  {/* Clinical Details */}
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2 text-xs">
                    {ver.chief_complaint && (
                      <p>
                        <span className="font-bold text-slate-700">Chief Complaint: </span>
                        <span className="text-slate-600">{ver.chief_complaint}</span>
                      </p>
                    )}
                    {ver.diagnosis && (
                      <p>
                        <span className="font-bold text-slate-700">Diagnosis: </span>
                        <span className="text-slate-900 font-semibold">{ver.diagnosis}</span>
                      </p>
                    )}
                    {vitalEntries.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {vitalEntries.map(([k, val]) => (
                          <span
                            key={k}
                            className="rounded-lg bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                          >
                            {k}: {String(val)}
                          </span>
                        ))}
                      </div>
                    )}
                    {ver.clinical_notes && (
                      <p>
                        <span className="font-bold text-slate-700">Clinical Notes: </span>
                        <span className="text-slate-600 whitespace-pre-line">
                          {ver.clinical_notes}
                        </span>
                      </p>
                    )}
                    {ver.general_instructions && (
                      <p>
                        <span className="font-bold text-slate-700">Instructions: </span>
                        <span className="text-slate-600 whitespace-pre-line">
                          {ver.general_instructions}
                        </span>
                      </p>
                    )}
                    {ver.follow_up_date && (
                      <p>
                        <span className="font-bold text-slate-700">Follow-up Date: </span>
                        <span className="font-semibold text-[#0F766E]">
                          {formatDate(ver.follow_up_date)} (PKT)
                        </span>
                      </p>
                    )}
                  </div>

                  {/* Medicine Items */}
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Prescribed Medicines ({ver.items.length})
                    </p>
                    {ver.items.length === 0 ? (
                      <p className="text-xs text-slate-500">No medicine items listed.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                        {ver.items.map((item, idx) => (
                          <div
                            key={`${item.medicine_name}-${idx}`}
                            className="p-3 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5"
                          >
                            <div>
                              <p className="font-bold text-slate-900">
                                {idx + 1}. {item.medicine_name}{" "}
                                <span className="font-semibold text-[#0F766E]">
                                  ({item.dosage})
                                </span>
                              </p>
                              {(item.timing_instruction || item.route || item.notes) && (
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  {[item.route, item.timing_instruction, item.notes]
                                    .filter(Boolean)
                                    .join(" • ")}
                                </p>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-700 shrink-0">
                              <span className="rounded-lg bg-teal-50 border border-teal-200 px-2 py-0.5 text-[#0F766E]">
                                {item.frequency}
                              </span>
                              <span className="rounded-lg bg-slate-100 border border-slate-200 px-2 py-0.5">
                                {item.duration}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
