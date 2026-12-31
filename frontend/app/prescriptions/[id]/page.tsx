"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { formatDate } from "@/lib/api";
import {
  formatPktDateTime,
  getDoctorPrescriptionVersions,
  getPatientPrescriptionVersions,
  type PrescriptionVersion,
} from "@/lib/clinicalApi";
import { downloadPrescriptionPdf } from "@/lib/prescriptionPdf";

export default function PrintablePrescriptionPage() {
  const params = useParams();
  const router = useRouter();
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const prescriptionId = Number(rawId);

  const [role, setRole] = useState<string>("");
  const [versions, setVersions] = useState<PrescriptionVersion[]>([]);
  const [selectedVersionNumber, setSelectedVersionNumber] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadData = useCallback(async (signal?: AbortSignal) => {
    if (!Number.isInteger(prescriptionId) || prescriptionId <= 0) {
      setError("Invalid prescription reference.");
      setLoading(false);
      return;
    }

    const token = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    const rawUser = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;
    if (!token || !rawUser) {
      router.push(`/login?redirect=${encodeURIComponent(`/prescriptions/${prescriptionId}`)}`);
      return;
    }

    let userRole = "";
    try {
      const parsed = JSON.parse(rawUser);
      userRole = String(parsed?.role || "").toLowerCase();
    } catch {
      router.push("/login");
      return;
    }
    setRole(userRole);

    if (userRole !== "patient" && userRole !== "doctor") {
      setError("Only authorized patients and prescribing doctors can view or print prescriptions.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    const res =
      userRole === "patient"
        ? await getPatientPrescriptionVersions(prescriptionId, signal)
        : await getDoctorPrescriptionVersions(prescriptionId, signal);

    if (signal?.aborted || (!res.ok && res.aborted)) {
      return;
    }

    setLoading(false);
    if (!res.ok) {
      if (res.unauthorized) {
        localStorage.removeItem("doctorMarkazToken");
        localStorage.removeItem("doctorMarkazUser");
        router.push("/login");
        return;
      }
      setError(res.message);
      return;
    }

    const sorted = [...(res.data.versions || [])].sort(
      (a, b) => a.version_number - b.version_number
    );
    setVersions(sorted);
    if (sorted.length > 0) {
      setSelectedVersionNumber(sorted[sorted.length - 1].version_number);
    }
  }, [prescriptionId, router]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => loadData(controller.signal));
    return () => controller.abort();
  }, [loadData]);

  const latestVersionNumber =
    versions.length > 0 ? versions[versions.length - 1].version_number : null;
  const activeVersion =
    versions.find((v) => v.version_number === selectedVersionNumber) ||
    (versions.length > 0 ? versions[versions.length - 1] : null);

  const dashboardHref = role === "doctor" ? "/doctor-dashboard" : "/dashboard";

  const vitalsEntries = Object.entries(activeVersion?.vitals_json || {}).filter(
    ([, v]) => v !== null && v !== undefined && String(v).trim() !== ""
  );

  return (
    <main className="min-h-screen bg-slate-100 text-slate-900 py-6 px-3 sm:px-6 print:bg-white print:p-0">
      <style jsx global>{`
        @media print {
          @page {
            size: A4;
            margin: 12mm;
          }
          body {
            background: #ffffff !important;
            color: #000000 !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Non-Printable Toolbar */}
      <div className="no-print mx-auto max-w-4xl mb-5 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href={dashboardHref}
            className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700 min-h-[40px]"
          >
            ← Back to Dashboard
          </Link>

          {versions.length > 1 && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="print-version-select"
                className="text-xs font-bold text-slate-600"
              >
                Version:
              </label>
              <select
                id="print-version-select"
                value={selectedVersionNumber ?? ""}
                onChange={(e) => setSelectedVersionNumber(Number(e.target.value))}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800"
              >
                {versions.map((v) => (
                  <option key={v.version_number} value={v.version_number}>
                    Version #{v.version_number} ({v.change_type}
                    {v.version_number === latestVersionNumber ? " - Latest" : " - Historical"})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => activeVersion && downloadPrescriptionPdf(activeVersion)}
            disabled={loading || Boolean(error) || !activeVersion}
            data-testid="download-prescription-pdf-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#0F766E] bg-white hover:bg-teal-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-[#0F766E] shadow-2xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed min-h-[42px]"
          >
            Download PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            disabled={loading || Boolean(error) || !activeVersion}
            data-testid="print-prescription-btn"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed min-h-[42px]"
          >
            Print / Save as PDF
          </button>
        </div>
      </div>

      {/* Loading / Error States */}
      {loading && (
        <div className="mx-auto max-w-4xl rounded-3xl border border-slate-200 bg-white p-12 text-center shadow-sm">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
          <p className="text-sm font-semibold text-slate-600">
            Loading official prescription...
          </p>
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          className="mx-auto max-w-2xl rounded-3xl border border-rose-200 bg-white p-8 text-center shadow-sm space-y-4"
        >
          <h1 className="text-lg font-extrabold text-rose-800">
            Unable to Open Prescription
          </h1>
          <p className="text-sm text-slate-600">{error}</p>
          <Link
            href={dashboardHref}
            className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] px-5 py-2.5 text-xs font-bold text-white"
          >
            Return to Dashboard
          </Link>
        </div>
      )}

      {/* A4 Prescription Sheet */}
      {!loading && !error && activeVersion && (
        <article className="mx-auto max-w-4xl rounded-2xl border border-slate-300 bg-white p-6 sm:p-10 shadow-md print:border-0 print:shadow-none print:rounded-none print:max-w-none print:p-0">
          {activeVersion.version_number !== latestVersionNumber && (
            <div className="mb-5 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-2.5 text-xs font-bold text-amber-950">
              HISTORICAL VERSION #{activeVersion.version_number} ({activeVersion.change_type.toUpperCase()}) — Superseded by Version #{latestVersionNumber}. Read-only archive copy.
            </div>
          )}

          {activeVersion.status === "voided" && (
            <div className="mb-5 rounded-xl border-2 border-rose-500 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-900">
              VOIDED PRESCRIPTION — This prescription is cancelled/voided and preserved for medical history only.
            </div>
          )}

          {/* Header: Doctor & Clinic Snapshot */}
          <header className="border-b-2 border-slate-900 pb-5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-widest text-[#0F766E] print:text-slate-700">
                Doctor Markaz • Peshawar Digital Prescription
              </p>
              <h1 className="text-2xl font-black text-slate-900 mt-1">
                {activeVersion.doctor_snapshot.doctor_name}
              </h1>
              {activeVersion.doctor_snapshot.doctor_qualification && (
                <p className="text-xs sm:text-sm font-semibold text-slate-700">
                  {activeVersion.doctor_snapshot.doctor_qualification}
                </p>
              )}
              {activeVersion.doctor_snapshot.doctor_pmdc && (
                <p className="text-xs font-bold text-slate-800 mt-0.5">
                  PMDC Reg. No: {activeVersion.doctor_snapshot.doctor_pmdc}
                </p>
              )}
            </div>

            <div className="sm:text-right text-xs text-slate-700 space-y-0.5">
              {activeVersion.doctor_snapshot.clinic_name && (
                <p className="text-sm font-extrabold text-slate-900">
                  {activeVersion.doctor_snapshot.clinic_name}
                </p>
              )}
              {activeVersion.doctor_snapshot.clinic_address && (
                <p className="max-w-xs sm:ml-auto">{activeVersion.doctor_snapshot.clinic_address}</p>
              )}
              <p className="pt-1 font-semibold">
                Rx #{activeVersion.prescription_id} • Version #{activeVersion.version_number} (
                {activeVersion.status.toUpperCase()})
              </p>
              <p>Issued / Recorded: {formatPktDateTime(activeVersion.created_at)}</p>
            </div>
          </header>

          {/* Patient Snapshot */}
          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-4 border-b border-slate-300 text-xs">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                Patient Name
              </span>
              <span className="font-extrabold text-sm text-slate-900">
                {activeVersion.patient_snapshot.patient_name}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                Age
              </span>
              <span className="font-bold text-slate-900">
                {activeVersion.patient_snapshot.patient_age_years !== null
                  ? `${activeVersion.patient_snapshot.patient_age_years} years`
                  : "N/A"}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                Gender
              </span>
              <span className="font-bold text-slate-900 capitalize">
                {activeVersion.patient_snapshot.patient_gender || "N/A"}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                Change Type
              </span>
              <span className="font-bold text-slate-900 capitalize">
                {activeVersion.change_type}
              </span>
            </div>
          </section>

          {/* Clinical Assessment */}
          <section className="py-4 border-b border-slate-200 space-y-2.5 text-xs sm:text-sm">
            {activeVersion.chief_complaint && (
              <p>
                <strong className="text-slate-900">Chief Complaint: </strong>
                <span className="text-slate-800">{activeVersion.chief_complaint}</span>
              </p>
            )}
            {activeVersion.diagnosis && (
              <p>
                <strong className="text-slate-900">Diagnosis: </strong>
                <span className="font-bold text-slate-900">{activeVersion.diagnosis}</span>
              </p>
            )}
            {vitalsEntries.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1 text-xs">
                <strong className="text-slate-900 mr-1">Vitals:</strong>
                {vitalsEntries.map(([k, val]) => (
                  <span
                    key={k}
                    className="rounded-md border border-slate-300 px-2 py-0.5 font-semibold text-slate-800"
                  >
                    {k}: {String(val)}
                  </span>
                ))}
              </div>
            )}
            {activeVersion.clinical_notes && (
              <p className="whitespace-pre-line text-slate-800">
                <strong className="text-slate-900">Clinical Notes: </strong>
                {activeVersion.clinical_notes}
              </p>
            )}
            {activeVersion.amendment_reason && (
              <p className="text-xs text-slate-700">
                <strong>Amendment Note: </strong>
                {activeVersion.amendment_reason}
              </p>
            )}
          </section>

          {/* Rx Medicine Table */}
          <section className="py-5 space-y-3">
            <h2 className="text-base font-black tracking-tight text-slate-900">
              ℞ Prescribed Medicines
            </h2>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-y-2 border-slate-900 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-700">
                    <th className="py-2.5 px-2.5">#</th>
                    <th className="py-2.5 px-2.5">Medicine &amp; Route</th>
                    <th className="py-2.5 px-2.5">Dosage</th>
                    <th className="py-2.5 px-2.5">Frequency</th>
                    <th className="py-2.5 px-2.5">Duration</th>
                    <th className="py-2.5 px-2.5">Timing / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {activeVersion.items.map((item, idx) => (
                    <tr key={`${item.medicine_name}-${idx}`}>
                      <td className="py-3 px-2.5 font-bold align-top">{idx + 1}</td>
                      <td className="py-3 px-2.5 align-top">
                        <p className="font-bold text-slate-900">
                          {item.medicine_name}
                          {item.strength ? ` (${item.strength})` : ""}
                        </p>
                        {item.route && (
                          <p className="text-[11px] text-slate-500 capitalize">
                            Route: {item.route}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-2.5 font-semibold align-top">{item.dosage}</td>
                      <td className="py-3 px-2.5 font-semibold align-top">{item.frequency}</td>
                      <td className="py-3 px-2.5 font-semibold align-top">{item.duration}</td>
                      <td className="py-3 px-2.5 text-slate-700 align-top">
                        {[item.timing_instruction, item.notes].filter(Boolean).join(" — ") || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {Array.isArray(activeVersion.prescribed_tests) &&
              activeVersion.prescribed_tests.length > 0 && (
                <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-1.5 text-xs sm:text-sm">
                  <h3 className="text-xs font-black uppercase tracking-wider text-indigo-950">
                    Prescribed Laboratory Tests ({activeVersion.prescribed_tests.length})
                  </h3>
                  <ul className="list-disc pl-5 space-y-1 text-slate-800">
                    {activeVersion.prescribed_tests.map((testEntry, tIdx) => {
                      const testName =
                        typeof testEntry === "string" ? testEntry : testEntry.test_name;
                      const sampleType =
                        typeof testEntry === "string" ? null : testEntry.sample_type;
                      const notes =
                        typeof testEntry === "string" ? null : testEntry.notes;
                      return (
                        <li key={`print-lab-${tIdx}`}>
                          <strong>{testName}</strong>
                          {sampleType ? ` (${sampleType})` : ""}
                          {notes ? ` — ${notes}` : ""}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
          </section>

          {/* Instructions & Follow-up Footer */}
          <footer className="border-t border-slate-300 pt-4 space-y-3 text-xs sm:text-sm">
            {activeVersion.general_instructions && (
              <div>
                <strong className="text-slate-900 block mb-0.5">General Advice &amp; Instructions:</strong>
                <p className="text-slate-800 whitespace-pre-line">
                  {activeVersion.general_instructions}
                </p>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-3 border-t border-dashed border-slate-300 text-xs text-slate-600">
              <p>
                <strong>Follow-up Date: </strong>
                {activeVersion.follow_up_date
                  ? `${formatDate(activeVersion.follow_up_date)} (PKT)`
                  : "As needed"}
              </p>
              <p className="font-semibold text-slate-800">
                Digitally issued by {activeVersion.doctor_snapshot.doctor_name} via Doctor Markaz
              </p>
            </div>
          </footer>
        </article>
      )}
    </main>
  );
}
