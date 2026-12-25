"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL, formatDate } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useModalAccessibility } from "@/lib/useModalAccessibility";

type QueueDoctor = {
  id: number;
  name: string;
  phone: string;
  email: string | null;
  specialization: string | null;
  area: string | null;
  qualification: string | null;
  clinic_name: string | null;
  pmdc_number: string | null;
  pmdc_expiry_date: string | null;
  verification_status: string;
  verification_submitted_at: string | null;
  verified_at?: string | null;
  last_reviewed_at?: string | null;
  document_count: number;
  days_until_expiry: number | null;
  expiry_alert_level: string | null;
};

type QueueCounts = {
  all: number;
  not_submitted?: number;
  pending: number;
  under_review: number;
  approved: number;
  rejected: number;
  resubmission_required?: number;
  suspended: number;
};

const REQUESTABLE_DOC_OPTIONS = [
  { key: "pmdc_certificate", label: "PMDC Certificate" },
  { key: "medical_degree", label: "Medical Degree" },
  { key: "specialty_certificate", label: "Specialty Cert" },
  { key: "cnic_front", label: "CNIC Front" },
  { key: "cnic_back", label: "CNIC Back" },
  { key: "clinic_license", label: "Clinic License" },
  { key: "other", label: "Other Supporting" },
];

type DossierResponse = {
  official_pmdc_search_url: string;
  doctor: QueueDoctor & {
    address: string | null;
    bio: string | null;
    experience: number;
    consultation_fee: string | number;
    pmdc_issue_date: string | null;
    verified_by_name: string | null;
    verified_at: string | null;
    rejection_reason: string | null;
    correction_notes: string | null;
    requested_documents?: string[];
    verification_feedback?: string | null;
    last_reviewed_at?: string | null;
  };
  documents: {
    id: number;
    document_type: string;
    original_filename: string;
    mime_type: string;
    file_size_bytes: number;
    review_status: string;
    created_at: string;
  }[];
  audit_logs: {
    id: number;
    actor_name: string | null;
    actor_role: string;
    action: string;
    previous_status: string | null;
    new_status: string;
    reason: string | null;
    created_at: string;
  }[];
};

const STATUS_TABS = [
  { key: "pending", label: "Pending" },
  { key: "under_review", label: "Under Review" },
  { key: "resubmission_required", label: "Resubmission Req." },
  { key: "not_submitted", label: "Not Submitted" },
  { key: "approved", label: "Verified" },
  { key: "rejected", label: "Rejected" },
  { key: "suspended", label: "Suspended" },
  { key: "all", label: "All" },
];

const STATUS_STYLE: Record<string, string> = {
  not_submitted: "bg-slate-100 text-slate-700 border-slate-300",
  pending: "bg-amber-50 text-amber-800 border-amber-200",
  under_review: "bg-sky-50 text-sky-800 border-sky-200",
  approved: "bg-emerald-50 text-emerald-800 border-emerald-200",
  resubmission_required: "bg-orange-50 text-orange-800 border-orange-200",
  rejected: "bg-rose-50 text-rose-800 border-rose-200",
  suspended: "bg-rose-100 text-rose-900 border-rose-300",
};

export type VerificationDecisionStatus =
  | "under_review"
  | "approved"
  | "rejected"
  | "resubmission_required"
  | "suspended";

export type PendingVerificationDecisionConfirm = {
  targetStatus: VerificationDecisionStatus;
  actionOverride?: string;
  actionVerb: string;
  doctorName: string;
  currentStatus: string;
  title: string;
  confirmLabel: string;
  variant: "default" | "destructive" | "warning";
  detailMessage: string;
};

const DECISION_CONFIRM_CONFIG: Record<
  VerificationDecisionStatus,
  {
    actionVerb: string;
    title: string;
    confirmLabel: string;
    variant: "default" | "destructive" | "warning";
    nextStatusLabel: string;
  }
> = {
  approved: {
    actionVerb: "approve and publicly verify",
    title: "Approve Doctor Verification",
    confirmLabel: "Approve & Verify",
    variant: "default",
    nextStatusLabel: "Approved",
  },
  under_review: {
    actionVerb: "mark verification under review for",
    title: "Mark Under Review",
    confirmLabel: "Confirm Under Review",
    variant: "warning",
    nextStatusLabel: "Under Review",
  },
  resubmission_required: {
    actionVerb: "request additional verification documents from",
    title: "Request Additional Documents",
    confirmLabel: "Confirm Document Request",
    variant: "warning",
    nextStatusLabel: "Resubmission Required",
  },
  rejected: {
    actionVerb: "reject",
    title: "Reject Doctor Verification",
    confirmLabel: "Reject Application",
    variant: "destructive",
    nextStatusLabel: "Rejected",
  },
  suspended: {
    actionVerb: "suspend",
    title: "Suspend Doctor Account",
    confirmLabel: "Suspend Doctor",
    variant: "destructive",
    nextStatusLabel: "Suspended",
  },
};

export function buildVerificationDecisionConfirm({
  targetStatus,
  actionOverride,
  doctorName,
  currentStatus,
}: {
  targetStatus: VerificationDecisionStatus;
  actionOverride?: string;
  doctorName: string;
  currentStatus?: string | null;
}): PendingVerificationDecisionConfirm {
  const cfg = DECISION_CONFIRM_CONFIG[targetStatus];
  const normalizedCurrent = String(currentStatus || "pending");
  const currentLabel = normalizedCurrent.replace(/_/g, " ");
  const removesVerification =
    normalizedCurrent === "approved" && targetStatus !== "approved";
  const detailMessage = removesVerification
    ? `Status will change from ${currentLabel} to ${cfg.nextStatusLabel}. This pauses the doctor's public verification badge and online video availability until re-approved.`
    : `Status will change from ${currentLabel} to ${cfg.nextStatusLabel}.`;

  return {
    targetStatus,
    actionOverride,
    actionVerb: cfg.actionVerb,
    doctorName,
    currentStatus: normalizedCurrent,
    title: cfg.title,
    confirmLabel: cfg.confirmLabel,
    variant: cfg.variant,
    detailMessage,
  };
}

type AdminVerificationSectionProps = {
  onVerificationChanged: () => void | Promise<void>;
};

export function AdminVerificationSection({ onVerificationChanged }: AdminVerificationSectionProps) {
  const [statusFilter, setStatusFilter] = useState("pending");
  const [searchInput, setSearchInput] = useState("");
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [doctors, setDoctors] = useState<QueueDoctor[]>([]);
  const [counts, setCounts] = useState<QueueCounts>({
    all: 0,
    pending: 0,
    under_review: 0,
    approved: 0,
    rejected: 0,
    suspended: 0,
  });
  const [totalPages, setTotalPages] = useState(1);

  // Selected review modal state
  const [dossier, setDossier] = useState<DossierResponse | null>(null);
  const [loadingDossier, setLoadingDossier] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [correctionNotes, setCorrectionNotes] = useState("");
  const [requestedDocTypes, setRequestedDocTypes] = useState<string[]>([]);
  const [submittingDecision, setSubmittingDecision] = useState(false);
  const [pendingDecisionConfirm, setPendingDecisionConfirm] =
    useState<PendingVerificationDecisionConfirm | null>(null);
  const [decisionConfirmError, setDecisionConfirmError] = useState("");

  const [previewDoc, setPreviewDoc] = useState<{
    filename: string;
    mimeType: string;
    objectUrl: string;
  } | null>(null);
  const previewDocRef = useRef<{
    filename: string;
    mimeType: string;
    objectUrl: string;
  } | null>(null);

  useEffect(() => {
    previewDocRef.current = previewDoc;
  }, [previewDoc]);

  const closePreviewDoc = useCallback(() => {
    if (previewDocRef.current?.objectUrl) {
      URL.revokeObjectURL(previewDocRef.current.objectUrl);
    }
    setPreviewDoc(null);
  }, []);

  const closeDossier = useCallback(() => {
    if (submittingDecision || pendingDecisionConfirm) return;
    closePreviewDoc();
    setDecisionConfirmError("");
    setDossier(null);
  }, [submittingDecision, pendingDecisionConfirm, closePreviewDoc]);

  const handleDossierRequestClose = useCallback(() => {
    if (previewDocRef.current) {
      closePreviewDoc();
      return;
    }
    closeDossier();
  }, [closePreviewDoc, closeDossier]);

  const {
    dialogRef: dossierDialogRef,
    titleId: dossierTitleId,
    descriptionId: dossierDescriptionId,
  } = useModalAccessibility({
    isOpen: Boolean(dossier),
    onClose: handleDossierRequestClose,
    disabled: submittingDecision || Boolean(pendingDecisionConfirm),
  });

  const requestQueueData = useCallback(async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      return null;
    }

    try {
      const params = new URLSearchParams({
        status: statusFilter,
        page: String(page),
        limit: "10",
      });
      if (searchInput.trim()) params.set("search", searchInput.trim());
      if (expiringOnly) params.set("expiring_days", "30");

      const res = await fetch(`${API_URL}/api/admin/verification/doctors?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        return { error: data.message || "Failed to load PMDC verification queue." };
      }

      return {
        error: "",
        doctors: (data.doctors || []) as QueueDoctor[],
        counts: (data.counts || null) as QueueCounts | null,
        totalPages: Number(data.pagination?.total_pages || 1),
      };
    } catch {
      return { error: "Server error loading PMDC verification queue." };
    }
  }, [statusFilter, page, searchInput, expiringOnly]);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError("");
    const result = await requestQueueData();
    if (!result) {
      setLoading(false);
      return;
    }
    if (result.error) {
      setError(result.error);
    } else {
      setDoctors(result.doctors || []);
      if (result.counts) setCounts(result.counts);
      setTotalPages(result.totalPages || 1);
    }
    setLoading(false);
  }, [requestQueueData]);

  useEffect(() => {
    let active = true;
    void requestQueueData().then((result) => {
      if (!active) return;
      if (!result) {
        setLoading(false);
        return;
      }
      if (result.error) {
        setError(result.error);
      } else {
        setError("");
        setDoctors(result.doctors || []);
        if (result.counts) setCounts(result.counts);
        setTotalPages(result.totalPages || 1);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [requestQueueData]);

  useEffect(() => {
    return () => {
      if (previewDoc?.objectUrl) {
        URL.revokeObjectURL(previewDoc.objectUrl);
      }
    };
  }, [previewDoc]);

  const openDossier = async (doctorId: number, preserveFeedback = false) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return;

    try {
      setLoadingDossier(true);
      if (!preserveFeedback) {
        setActionError("");
        setActionMessage("");
        setDecisionReason("");
        setCorrectionNotes("");
        setRequestedDocTypes([]);
      }
      const res = await fetch(`${API_URL}/api/admin/verification/doctors/${doctorId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message || "Failed to load verification dossier.");
        return;
      }
      setDossier(data);
      if (Array.isArray(data.doctor?.requested_documents)) {
        setRequestedDocTypes(data.doctor.requested_documents);
      }
    } catch {
      setError("Unable to open verification dossier.");
    } finally {
      setLoadingDossier(false);
    }
  };

  const viewPrivateDoc = async (doc: DossierResponse["documents"][number]) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return;

    try {
      setActionError("");
      const res = await fetch(`${API_URL}/api/admin/verification/documents/${doc.id}/file`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setActionError(err.message || "Could not load verification document.");
        return;
      }
      const blob = await res.blob();
      if (previewDoc?.objectUrl) URL.revokeObjectURL(previewDoc.objectUrl);
      setPreviewDoc({
        filename: doc.original_filename,
        mimeType: doc.mime_type,
        objectUrl: URL.createObjectURL(blob),
      });
    } catch {
      setActionError("Network error while opening private document.");
    }
  };

  const executeDecision = async (
    targetStatus:
      | "under_review"
      | "approved"
      | "rejected"
      | "resubmission_required"
      | "suspended",
    actionOverride?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!dossier) return { ok: false, error: "Verification dossier not loaded." };
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return { ok: false, error: "Authentication session expired." };

    try {
      setSubmittingDecision(true);
      const res = await fetch(`${API_URL}/api/admin/verification/doctors/${dossier.doctor.id}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          status: targetStatus,
          ...(actionOverride ? { action: actionOverride } : {}),
          reason: decisionReason.trim() || undefined,
          correction_notes: correctionNotes.trim() || undefined,
          ...(targetStatus === "resubmission_required"
            ? { requested_documents: requestedDocTypes }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        const msg = data.message || "Could not update verification status.";
        setActionError(msg);
        return { ok: false, error: msg };
      }

      setActionMessage(data.message || "Verification status updated.");
      await openDossier(dossier.doctor.id, true);
      await loadQueue();
      await onVerificationChanged();
      return { ok: true };
    } catch {
      const msg = "Server error submitting verification decision.";
      setActionError(msg);
      return { ok: false, error: msg };
    } finally {
      setSubmittingDecision(false);
    }
  };

  const submitDecision = (
    targetStatus: VerificationDecisionStatus,
    actionOverride?: string
  ) => {
    if (!dossier || submittingDecision) return;
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return;

    setActionError("");
    setActionMessage("");
    setDecisionConfirmError("");

    const explanation = decisionReason.trim() || correctionNotes.trim();
    if (
      (targetStatus === "rejected" ||
        targetStatus === "resubmission_required" ||
        targetStatus === "suspended") &&
      explanation.length < 5
    ) {
      setActionError(
        "Please enter a clear reason or instructions (at least 5 characters) before rejecting, requesting documents, or suspending."
      );
      return;
    }

    setPendingDecisionConfirm(
      buildVerificationDecisionConfirm({
        targetStatus,
        actionOverride,
        doctorName: dossier.doctor.name,
        currentStatus: dossier.doctor.verification_status,
      })
    );
  };

  const handleConfirmDecision = async () => {
    if (!pendingDecisionConfirm || submittingDecision) return;
    setDecisionConfirmError("");
    const result = await executeDecision(
      pendingDecisionConfirm.targetStatus,
      pendingDecisionConfirm.actionOverride
    );
    if (result.ok) {
      setPendingDecisionConfirm(null);
      setDecisionConfirmError("");
    } else if (result.error) {
      setDecisionConfirmError(result.error);
    }
  };

  return (
    <section className="mb-8 sm:mb-10 overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
      <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
              PMDC Verification Queue
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Manually inspect submitted PMDC numbers, certificates, and credentials against official PMDC records.
            </p>
          </div>
          <a
            href="https://verification.pmdc.pk"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center rounded-xl border border-teal-200 bg-teal-50 hover:bg-teal-100 px-3.5 py-2 text-xs font-bold text-[#0F766E]"
          >
            Open Official PMDC Search ↗
          </a>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex flex-wrap gap-2">
          {STATUS_TABS.map((tab) => {
            const countVal = counts[tab.key as keyof QueueCounts] ?? 0;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  if (statusFilter === tab.key && page === 1) {
                    void loadQueue();
                  } else {
                    setStatusFilter(tab.key);
                    setPage(1);
                  }
                }}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold border transition cursor-pointer ${
                  statusFilter === tab.key
                    ? "bg-[#0F766E] text-white border-[#0F766E]"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {tab.label} ({countVal})
              </button>
            );
          })}
        </div>

        {/* Search & Expiry Filter */}
        <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(1);
            }}
            placeholder="Search by doctor name, PMDC #, phone, or clinic..."
            className="flex-1 min-h-[42px] rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-base sm:text-sm text-[#1E293B] outline-none focus:border-[#0F766E] focus:bg-white"
          />
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={expiringOnly}
              onChange={(e) => {
                setExpiringOnly(e.target.checked);
                setPage(1);
              }}
              className="rounded border-slate-300 text-[#0F766E]"
            />
            <span>Expiring ≤ 30 days</span>
          </label>
        </div>
      </div>

      {error && (
        <div className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
          ⚠️ {error}
        </div>
      )}

      {/* Queue List */}
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead className="bg-slate-50 border-b border-slate-200/70">
            <tr>
              {["Doctor", "PMDC #", "Specialty / Area", "Docs", "Status", "Action"].map((h) => (
                <th key={h} className="whitespace-nowrap px-4 sm:px-6 py-3 text-xs font-bold uppercase tracking-wider text-slate-600">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-6 py-8 text-center text-xs text-slate-400">
                  Loading verification queue...
                </td>
              </tr>
            ) : doctors.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-6 py-8 text-center text-xs text-slate-400">
                  No doctors match the current verification filter.
                </td>
              </tr>
            ) : (
              doctors.map((doc) => (
                <tr key={doc.id} className="hover:bg-slate-50/70">
                  <td className="px-4 sm:px-6 py-3.5">
                    <p className="font-bold text-slate-900 text-xs sm:text-sm">{doc.name}</p>
                    <p className="text-[11px] text-slate-500">{doc.phone}</p>
                    {doc.verification_submitted_at && (
                      <p className="text-[10px] text-slate-400">
                        Submitted: {formatDate(doc.verification_submitted_at)}
                      </p>
                    )}
                  </td>
                  <td className="px-4 sm:px-6 py-3.5 text-xs">
                    <p className="font-mono font-bold text-slate-800">{doc.pmdc_number || "Not set"}</p>
                    {doc.expiry_alert_level && (
                      <span className="inline-block mt-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                        {doc.expiry_alert_level === "expired"
                          ? "PMDC Expired"
                          : `Expires in ${doc.days_until_expiry}d`}
                      </span>
                    )}
                  </td>
                  <td className="px-4 sm:px-6 py-3.5 text-xs text-slate-700">
                    <p>{doc.specialization || "N/A"}</p>
                    <p className="text-[11px] text-slate-500">{doc.area || "N/A"}</p>
                  </td>
                  <td className="px-4 sm:px-6 py-3.5 text-xs font-bold text-slate-700">
                    {doc.document_count}
                  </td>
                  <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold capitalize ${
                        STATUS_STYLE[doc.verification_status] || STATUS_STYLE.pending
                      }`}
                    >
                      {doc.verification_status.replace(/_/g, " ")}
                    </span>
                  </td>
                  <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                    <button
                      type="button"
                      disabled={loadingDossier}
                      onClick={() => void openDossier(doc.id)}
                      className="rounded-lg bg-[#0F766E] hover:bg-[#115E59] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                    >
                      Review
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between border-t border-slate-100 px-4 sm:px-6 py-3 text-xs">
          <span className="text-slate-500">Page {page} of {totalPages}</span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-200 px-3 py-1 font-bold disabled:opacity-40 cursor-pointer"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-slate-200 px-3 py-1 font-bold disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Detailed Verification Dossier Modal */}
      {dossier && (
        <div
          ref={dossierDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/65"
          role="dialog"
          aria-modal="true"
          aria-labelledby={dossierTitleId}
          aria-describedby={dossierDescriptionId}
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDossier();
          }}
        >
          <div
            className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl sm:rounded-3xl bg-white p-5 sm:p-7 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3
                  id={dossierTitleId}
                  className="text-lg font-extrabold text-[#1E293B]"
                >
                  Review: {dossier.doctor.name}
                </h3>
                <p id={dossierDescriptionId} className="text-xs text-slate-500">
                  PMDC: <strong className="font-mono text-slate-800">{dossier.doctor.pmdc_number || "Not set"}</strong>
                  {dossier.doctor.pmdc_expiry_date ? ` • Expiry: ${dossier.doctor.pmdc_expiry_date}` : ""}
                  {` • ${dossier.doctor.qualification || "N/A"}`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={dossier.official_pmdc_search_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-bold text-[#0F766E]"
                >
                  Verify on PMDC ↗
                </a>
                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => closeDossier()}
                  aria-label="Close verification dossier"
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-600 cursor-pointer disabled:opacity-50"
                >
                  Close
                </button>
              </div>
            </div>

            {actionError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
                ⚠️ {actionError}
              </div>
            )}
            {actionMessage && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                ✓ {actionMessage}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="rounded-2xl bg-slate-50 p-4 space-y-1.5">
                <p><strong>Phone:</strong> {dossier.doctor.phone}</p>
                <p><strong>Specialization:</strong> {dossier.doctor.specialization || "N/A"}</p>
                <p><strong>Area:</strong> {dossier.doctor.area || "N/A"}</p>
                <p><strong>Clinic:</strong> {dossier.doctor.clinic_name || "N/A"}</p>
                <p><strong>Address:</strong> {dossier.doctor.address || "N/A"}</p>
                <p>
                  <strong>Submitted:</strong>{" "}
                  {dossier.doctor.verification_submitted_at
                    ? formatDate(dossier.doctor.verification_submitted_at)
                    : "Not submitted"}
                </p>
                <p>
                  <strong>Last Reviewed:</strong>{" "}
                  {dossier.doctor.last_reviewed_at
                    ? formatDate(dossier.doctor.last_reviewed_at)
                    : "Pending"}
                </p>
                {dossier.doctor.verified_at && (
                  <p>
                    <strong>Verified On:</strong> {formatDate(dossier.doctor.verified_at)}
                    {dossier.doctor.verified_by_name ? ` (by ${dossier.doctor.verified_by_name})` : ""}
                  </p>
                )}
              </div>

              <div className="rounded-2xl bg-slate-50 p-4 space-y-2">
                <p className="font-bold text-slate-700">Submitted Private Documents ({dossier.documents.length})</p>
                {dossier.documents.length === 0 ? (
                  <p className="text-rose-600 font-semibold">No documents uploaded yet (required before approval).</p>
                ) : (
                  <div className="space-y-2">
                    {dossier.documents.map((doc) => (
                      <div key={doc.id} className="flex items-center justify-between gap-2 rounded-xl bg-white p-2.5 border border-slate-200">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-800 capitalize">{doc.document_type.replace(/_/g, " ")}</p>
                          <p className="text-[10px] text-slate-500 truncate">{doc.original_filename}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void viewPrivateDoc(doc)}
                          className="rounded-lg bg-teal-50 px-2.5 py-1 text-xs font-bold text-[#0F766E] cursor-pointer shrink-0"
                        >
                          Preview
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {previewDoc && (
              <div
                role="region"
                aria-labelledby="admin-verification-preview-title"
                className="rounded-2xl border border-slate-200 bg-slate-50 p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <strong id="admin-verification-preview-title" className="truncate">
                    {previewDoc.filename}
                  </strong>
                  <button
                    type="button"
                    onClick={closePreviewDoc}
                    aria-label="Close document preview"
                    className="text-rose-600 font-bold cursor-pointer"
                  >
                    Close Preview
                  </button>
                </div>
                {previewDoc.mimeType === "application/pdf" ? (
                  <iframe src={previewDoc.objectUrl} title={previewDoc.filename} className="w-full h-80 rounded-lg bg-white" />
                ) : (
                  <Image
                    src={previewDoc.objectUrl}
                    alt={previewDoc.filename}
                    width={900}
                    height={700}
                    unoptimized
                    className="max-h-80 w-auto mx-auto rounded-lg object-contain"
                  />
                )}
              </div>
            )}

            {/* Admin Decision Controls */}
            <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
              <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                Verification Decision
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="admin-verification-decision-reason" className="sr-only">
                    Decision reason
                  </label>
                  <input
                    id="admin-verification-decision-reason"
                    type="text"
                    value={decisionReason}
                    onChange={(e) => setDecisionReason(e.target.value)}
                    placeholder="Decision reason (required for Reject / Request Docs / Suspend)"
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 text-base sm:text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="admin-verification-correction-notes" className="sr-only">
                    Additional instructions for doctor
                  </label>
                  <input
                    id="admin-verification-correction-notes"
                    type="text"
                    value={correctionNotes}
                    onChange={(e) => setCorrectionNotes(e.target.value)}
                    placeholder="Additional instructions for doctor (optional)"
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 text-base sm:text-sm"
                  />
                </div>
              </div>

              {/* Optional Document Request Checklist */}
              <div className="rounded-xl bg-slate-50 p-3 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Request Additional Documents (optional when requesting resubmission)
                </p>
                <div className="flex flex-wrap gap-2">
                  {REQUESTABLE_DOC_OPTIONS.map((opt) => {
                    const checked = requestedDocTypes.includes(opt.key);
                    return (
                      <label
                        key={opt.key}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                          checked
                            ? "bg-orange-50 border-orange-300 text-orange-900"
                            : "bg-white border-slate-200 text-slate-700"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setRequestedDocTypes((prev) =>
                                prev.includes(opt.key) ? prev : [...prev, opt.key]
                              );
                            } else {
                              setRequestedDocTypes((prev) => prev.filter((k) => k !== opt.key));
                            }
                          }}
                          className="accent-orange-600"
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => void submitDecision("under_review")}
                  className="rounded-xl bg-sky-600 hover:bg-sky-700 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  Mark Under Review
                </button>
                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => void submitDecision("approved")}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  Approve Doctor
                </button>
                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => void submitDecision("resubmission_required", "additional_documents_requested")}
                  className="rounded-xl bg-orange-600 hover:bg-orange-700 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  Request Additional Documents
                </button>
                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => void submitDecision("rejected")}
                  className="rounded-xl bg-rose-600 hover:bg-rose-700 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  Reject
                </button>
                <button
                  type="button"
                  disabled={submittingDecision}
                  onClick={() => void submitDecision("suspended")}
                  className="rounded-xl bg-slate-800 hover:bg-slate-900 px-3.5 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  Suspend
                </button>
              </div>
            </div>

            {/* Audit Log Timeline */}
            {dossier.audit_logs.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Audit Log Timeline
                </h4>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {dossier.audit_logs.map((log) => (
                    <div key={log.id} className="rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-600">
                      <div className="flex items-center justify-between gap-2 font-bold text-slate-800">
                        <span>
                          {log.action} ({log.previous_status || "new"} → {log.new_status}) • {log.actor_name || log.actor_role}
                        </span>
                        <span className="text-[10px] font-normal text-slate-400">{formatDate(log.created_at)}</span>
                      </div>
                      {log.reason && <p className="mt-0.5">{log.reason}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <ConfirmDialog
        isOpen={Boolean(pendingDecisionConfirm)}
        title={pendingDecisionConfirm?.title || "Confirm Action"}
        message={
          pendingDecisionConfirm
            ? `Confirm you want to ${pendingDecisionConfirm.actionVerb} ${pendingDecisionConfirm.doctorName}? ${pendingDecisionConfirm.detailMessage}`
            : ""
        }
        confirmLabel={pendingDecisionConfirm?.confirmLabel || "Confirm"}
        loadingLabel="Submitting..."
        variant={pendingDecisionConfirm?.variant || "default"}
        loading={submittingDecision}
        error={decisionConfirmError}
        onCancel={() => {
          if (submittingDecision) return;
          setPendingDecisionConfirm(null);
          setDecisionConfirmError("");
        }}
        onConfirm={handleConfirmDecision}
      />
    </section>
  );
}
