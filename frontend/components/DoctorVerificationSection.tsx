"use client";

import Image from "next/image";
import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { API_URL, formatDate } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useModalAccessibility } from "@/lib/useModalAccessibility";

export type VerificationStatusSummary = {
  id: number;
  name: string;
  pmdc_number: string | null;
  pmdc_issue_date: string | null;
  pmdc_expiry_date: string | null;
  specialization_id: number | null;
  area_id: number | null;
  qualification: string | null;
  experience: number;
  consultation_fee: string | number;
  clinic_name: string | null;
  address: string | null;
  bio: string | null;
  is_verified: boolean;
  verification_status:
    | "not_submitted"
    | "pending"
    | "under_review"
    | "approved"
    | "rejected"
    | "resubmission_required"
    | "suspended";
  verification_submitted_at?: string | null;
  verified_at?: string | null;
  last_reviewed_at?: string | null;
  rejection_reason: string | null;
  correction_notes: string | null;
  requested_documents?: string[];
  verification_feedback?: string | null;
  days_until_expiry: number | null;
  expiry_alert_level: "expired" | "critical_7d" | "warning_30d" | null;
  is_pmdc_expired: boolean;
};

type VerificationDoc = {
  id: number;
  document_type: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  review_status: string;
  reviewer_note: string | null;
  created_at: string;
};

type AuditLogItem = {
  id: number;
  actor_role: string;
  action: string;
  previous_status: string | null;
  new_status: string;
  reason: string | null;
  created_at: string;
};

type LookupOption = {
  id: number;
  name: string;
};

const DOC_TYPE_LABELS: Record<string, string> = {
  pmdc_certificate: "PMDC Registration Certificate",
  medical_degree: "Medical Degree (MBBS / BDS)",
  specialty_certificate: "Specialty Certificate (FCPS / MD)",
  cnic_front: "CNIC (Front)",
  cnic_back: "CNIC (Back)",
  clinic_license: "Clinic / Practice License",
  other: "Supporting Document",
};

const STATUS_BADGE: Record<string, { label: string; badgeClass: string }> = {
  not_submitted: {
    label: "Not Submitted",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-300",
  },
  pending: {
    label: "Pending Review",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  under_review: {
    label: "Under Review",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  approved: {
    label: "PMDC Verified",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  resubmission_required: {
    label: "Resubmission Required",
    badgeClass: "bg-orange-50 text-orange-800 border-orange-200",
  },
  rejected: {
    label: "Rejected",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
  suspended: {
    label: "Suspended",
    badgeClass: "bg-rose-100 text-rose-900 border-rose-300",
  },
};

type DoctorVerificationSectionProps = {
  onUnauthorized: () => void;
  onStatusChanged?: () => void;
};

export function DoctorVerificationSection({
  onUnauthorized,
  onStatusChanged,
}: DoctorVerificationSectionProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [summary, setSummary] = useState<VerificationStatusSummary | null>(null);
  const [documents, setDocuments] = useState<VerificationDoc[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [specializations, setSpecializations] = useState<LookupOption[]>([]);
  const [areas, setAreas] = useState<LookupOption[]>([]);

  // Editable form state
  const [pmdcNumber, setPmdcNumber] = useState("");
  const [pmdcIssueDate, setPmdcIssueDate] = useState("");
  const [pmdcExpiryDate, setPmdcExpiryDate] = useState("");
  const [specializationId, setSpecializationId] = useState("");
  const [areaId, setAreaId] = useState("");
  const [qualification, setQualification] = useState("");
  const [experience, setExperience] = useState("0");
  const [consultationFee, setConsultationFee] = useState("0");
  const [clinicName, setClinicName] = useState("");
  const [address, setAddress] = useState("");
  const [bio, setBio] = useState("");

  const [saving, setSaving] = useState(false);
  const [submittingApplication, setSubmittingApplication] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");

  // Upload state
  const [docType, setDocType] = useState("pmdc_certificate");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadMessage, setUploadMessage] = useState("");
  const [removingDocId, setRemovingDocId] = useState<number | null>(null);
  const [pendingRemoveDocId, setPendingRemoveDocId] = useState<number | null>(null);
  const [removeConfirmError, setRemoveConfirmError] = useState("");

  // Authenticated inline document preview state
  const [previewDoc, setPreviewDoc] = useState<{
    filename: string;
    mimeType: string;
    objectUrl: string;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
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

  const {
    dialogRef: previewDialogRef,
    titleId: previewTitleId,
  } = useModalAccessibility({
    isOpen: Boolean(previewDoc),
    onClose: closePreviewDoc,
  });

  const applyVerificationPayload = useCallback(
    (payload: {
      summary: VerificationStatusSummary;
      documents: VerificationDoc[];
      auditLogs: AuditLogItem[];
      specializations: LookupOption[];
      areas: LookupOption[];
    }) => {
      const v = payload.summary;
      setSummary(v);
      setDocuments(payload.documents);
      setAuditLogs(payload.auditLogs);
      setSpecializations(payload.specializations);
      setAreas(payload.areas);

      setPmdcNumber(v.pmdc_number || "");
      setPmdcIssueDate(v.pmdc_issue_date ? String(v.pmdc_issue_date).slice(0, 10) : "");
      setPmdcExpiryDate(v.pmdc_expiry_date ? String(v.pmdc_expiry_date).slice(0, 10) : "");
      setSpecializationId(v.specialization_id ? String(v.specialization_id) : "");
      setAreaId(v.area_id ? String(v.area_id) : "");
      setQualification(v.qualification || "");
      setExperience(String(v.experience ?? 0));
      setConsultationFee(String(v.consultation_fee ?? 0));
      setClinicName(v.clinic_name || "");
      setAddress(v.address || "");
      setBio(v.bio || "");
    },
    []
  );

  const requestVerificationData = useCallback(async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      return { unauthorized: true as const };
    }

    try {
      const [verifRes, specRes, areaRes] = await Promise.all([
        fetch(`${API_URL}/api/doctor/verification`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`${API_URL}/api/public/specializations`),
        fetch(`${API_URL}/api/public/areas`),
      ]);

      if (verifRes.status === 401) {
        return { unauthorized: true as const };
      }

      const verifData = await verifRes.json();
      const specData = await specRes.json();
      const areaData = await areaRes.json();

      if (!verifRes.ok || !verifData.success) {
        return {
          unauthorized: false as const,
          error: verifData.message || "Failed to load verification details.",
        };
      }

      return {
        unauthorized: false as const,
        error: "",
        summary: verifData.verification as VerificationStatusSummary,
        documents: (verifData.documents || []) as VerificationDoc[],
        auditLogs: (verifData.audit_logs || []) as AuditLogItem[],
        specializations: (specData.specializations || []) as LookupOption[],
        areas: (areaData.areas || []) as LookupOption[],
      };
    } catch {
      return {
        unauthorized: false as const,
        error: "Unable to load PMDC verification data.",
      };
    }
  }, []);

  const loadVerification = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const result = await requestVerificationData();
    if (result.unauthorized) {
      setLoading(false);
      onUnauthorized();
      return;
    }
    if (result.error || !result.summary) {
      setLoadError(result.error || "Failed to load verification details.");
    } else {
      applyVerificationPayload({
        summary: result.summary,
        documents: result.documents || [],
        auditLogs: result.auditLogs || [],
        specializations: result.specializations || [],
        areas: result.areas || [],
      });
    }
    setLoading(false);
  }, [requestVerificationData, applyVerificationPayload, onUnauthorized]);

  useEffect(() => {
    let active = true;
    void requestVerificationData().then((result) => {
      if (!active) return;
      if (result.unauthorized) {
        setLoading(false);
        onUnauthorized();
        return;
      }
      if (result.error || !result.summary) {
        setLoadError(result.error || "Failed to load verification details.");
      } else {
        setLoadError("");
        applyVerificationPayload({
          summary: result.summary,
          documents: result.documents || [],
          auditLogs: result.auditLogs || [],
          specializations: result.specializations || [],
          areas: result.areas || [],
        });
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [requestVerificationData, applyVerificationPayload, onUnauthorized]);

  useEffect(() => {
    return () => {
      if (previewDoc?.objectUrl) {
        URL.revokeObjectURL(previewDoc.objectUrl);
      }
    };
  }, [previewDoc]);

  const handleSaveDetails = async (e: FormEvent, resubmit = false) => {
    e.preventDefault();
    setSaveError("");
    setSaveMessage("");

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    if (!pmdcNumber.trim()) {
      setSaveError("PMDC registration number is required.");
      return;
    }
    if (!specializationId || !areaId) {
      setSaveError("Please select both a specialization and service area.");
      return;
    }

    try {
      setSaving(true);
      const res = await fetch(`${API_URL}/api/doctor/verification`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          pmdc_number: pmdcNumber.trim(),
          pmdc_issue_date: pmdcIssueDate || null,
          pmdc_expiry_date: pmdcExpiryDate || null,
          specialization_id: Number(specializationId),
          area_id: Number(areaId),
          qualification: qualification.trim(),
          experience: experience === "" ? 0 : Number(experience),
          consultation_fee: consultationFee === "" ? 0 : Number(consultationFee),
          clinic_name: clinicName.trim(),
          address: address.trim(),
          bio: bio.trim() || null,
          resubmit,
        }),
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setSaveError(data.message || "Could not update verification details.");
        return;
      }

      setSaveMessage(data.message || "Verification details updated.");
      await loadVerification();
      onStatusChanged?.();
    } catch {
      setSaveError("Server error while updating verification details.");
    } finally {
      setSaving(false);
    }
  };

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploadError("");
    setUploadMessage("");

    if (file.size > 4 * 1024 * 1024) {
      setUploadError("File exceeds the 4 MB maximum upload size limit.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setUploading(true);
      const formData = new FormData();
      formData.append("document_type", docType);
      formData.append("document", file);

      const res = await fetch(`${API_URL}/api/doctor/verification/documents`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setUploadError(data.message || "Document upload failed.");
        return;
      }

      setUploadMessage(data.message || "Document uploaded securely.");
      await loadVerification();
    } catch {
      setUploadError("Unable to upload document.");
    } finally {
      setUploading(false);
    }
  };

  const handlePreviewDoc = async (doc: VerificationDoc) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setPreviewLoading(true);
      setUploadError("");
      const res = await fetch(`${API_URL}/api/doctor/verification/documents/${doc.id}/file`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setUploadError(errData.message || "Unable to open private document.");
        return;
      }

      const blob = await res.blob();
      if (previewDoc?.objectUrl) {
        URL.revokeObjectURL(previewDoc.objectUrl);
      }
      setPreviewDoc({
        filename: doc.original_filename,
        mimeType: doc.mime_type,
        objectUrl: URL.createObjectURL(blob),
      });
    } catch {
      setUploadError("Failed to download document for preview.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleRemoveDoc = (docId: number) => {
    setUploadError("");
    setRemoveConfirmError("");
    setPendingRemoveDocId(docId);
  };

  const executeRemoveDoc = async () => {
    if (pendingRemoveDocId === null || removingDocId !== null) return;
    const docId = pendingRemoveDocId;
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      setPendingRemoveDocId(null);
      onUnauthorized();
      return;
    }

    try {
      setRemovingDocId(docId);
      setUploadError("");
      setRemoveConfirmError("");
      const res = await fetch(`${API_URL}/api/doctor/verification/documents/${docId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        const msg = data.message || "Could not remove document.";
        setUploadError(msg);
        setRemoveConfirmError(msg);
        return;
      }
      setUploadMessage("Document removed.");
      setPendingRemoveDocId(null);
      await loadVerification();
    } catch {
      const msg = "Failed to remove document.";
      setUploadError(msg);
      setRemoveConfirmError(msg);
    } finally {
      setRemovingDocId(null);
    }
  };

  const handleSubmitApplication = async () => {
    setSaveError("");
    setSaveMessage("");

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setSubmittingApplication(true);
      const res = await fetch(`${API_URL}/api/doctor/verification/submit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setSaveError(data.message || "Could not submit verification application.");
        return;
      }

      setSaveMessage(data.message || "Verification application submitted for admin review.");
      await loadVerification();
      onStatusChanged?.();
    } catch {
      setSaveError("Unable to submit verification application.");
    } finally {
      setSubmittingApplication(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-3xl border border-slate-200/80 bg-white p-8 shadow-2xs animate-pulse space-y-4">
        <div className="h-6 w-56 bg-slate-200 rounded" />
        <div className="h-20 w-full bg-slate-100 rounded-2xl" />
        <div className="h-44 w-full bg-slate-100 rounded-2xl" />
      </div>
    );
  }

  const statusVal = summary?.verification_status || "pending";
  const badge = STATUS_BADGE[statusVal] || STATUS_BADGE.pending;
  const isUnderReview = statusVal === "under_review";
  const canResubmit =
    statusVal === "not_submitted" ||
    statusVal === "resubmission_required" ||
    statusVal === "rejected" ||
    statusVal === "suspended";
  const hasPmdcCert = documents.some((d) => d.document_type === "pmdc_certificate");
  const requestedDocTypes = Array.isArray(summary?.requested_documents)
    ? summary.requested_documents
    : [];
  const uploadedDocTypeSet = new Set(documents.map((d) => d.document_type));
  const missingRequestedDocs = requestedDocTypes.filter((t) => !uploadedDocTypeSet.has(t));

  return (
    <div className="space-y-6">
      {loadError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm font-semibold text-rose-700 flex flex-wrap items-center justify-between gap-3">
          <span>⚠️ {loadError}</span>
          <button
            type="button"
            onClick={() => void loadVerification()}
            className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-bold text-rose-700 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Status Card */}
      <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-lg font-extrabold text-[#1E293B]">
              PMDC Verification Status
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Only approved doctors appear in public search and can accept new appointments.
            </p>
          </div>
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-bold ${badge.badgeClass}`}
          >
            {badge.label}
          </span>
        </div>

        {/* Submission / Review / Verified Dates */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl border border-slate-200/70 bg-slate-50 px-3.5 py-2.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
              Submitted Date
            </span>
            <span className="font-bold text-slate-800">
              {summary?.verification_submitted_at ? formatDate(summary.verification_submitted_at) : "Not yet submitted"}
            </span>
          </div>
          <div className="rounded-xl border border-slate-200/70 bg-slate-50 px-3.5 py-2.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
              Last Reviewed
            </span>
            <span className="font-bold text-slate-800">
              {summary?.last_reviewed_at ? formatDate(summary.last_reviewed_at) : "Awaiting review"}
            </span>
          </div>
          <div className="rounded-xl border border-slate-200/70 bg-slate-50 px-3.5 py-2.5">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
              Verified Date
            </span>
            <span className="font-bold text-emerald-700">
              {summary?.is_verified && summary?.verified_at ? formatDate(summary.verified_at) : "Not verified"}
            </span>
          </div>
        </div>

        {isUnderReview && (
          <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-xs sm:text-sm text-sky-900 font-semibold">
            Your application is currently under administrator review. Editing PMDC details, uploading/removing documents, and repeated submissions are locked until the review decision is issued.
          </div>
        )}

        {(summary?.rejection_reason || summary?.correction_notes || summary?.verification_feedback) && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50/80 p-4 text-xs sm:text-sm text-rose-800 space-y-1">
            {summary.rejection_reason && (
              <p>
                <strong>Reason:</strong> {summary.rejection_reason}
              </p>
            )}
            {summary.correction_notes && (
              <p>
                <strong>Review Feedback / Instructions:</strong> {summary.correction_notes}
              </p>
            )}
            {!summary.rejection_reason && !summary.correction_notes && summary.verification_feedback && (
              <p>
                <strong>Reviewer Feedback:</strong> {summary.verification_feedback}
              </p>
            )}
          </div>
        )}

        {requestedDocTypes.length > 0 && statusVal !== "approved" && (
          <div className="rounded-2xl border border-orange-200 bg-orange-50/80 p-4 text-xs sm:text-sm text-orange-900 space-y-2">
            <p className="font-bold">
              Requested Verification Documents ({requestedDocTypes.length - missingRequestedDocs.length}/{requestedDocTypes.length} uploaded):
            </p>
            <div className="flex flex-wrap gap-2">
              {requestedDocTypes.map((reqType) => {
                const satisfied = uploadedDocTypeSet.has(reqType);
                return (
                  <span
                    key={reqType}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${
                      satisfied
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-white border-orange-300 text-orange-900"
                    }`}
                  >
                    {satisfied ? "✓ " : "• "}
                    {DOC_TYPE_LABELS[reqType] || reqType.replace(/_/g, " ")}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {summary?.expiry_alert_level && (
          <div
            className={`rounded-2xl border p-4 text-xs sm:text-sm font-semibold ${
              summary.expiry_alert_level === "expired" ||
              summary.expiry_alert_level === "critical_7d"
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {summary.expiry_alert_level === "expired"
              ? "Your PMDC registration has expired. Please upload a renewed PMDC certificate and update your expiry date below for re-verification."
              : `Your PMDC registration expires in ${summary.days_until_expiry} day${
                  summary.days_until_expiry === 1 ? "" : "s"
                } (${summary.pmdc_expiry_date}). Please upload your renewal before expiry to keep your verified status active.`}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Form: PMDC & Practice Details */}
        <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs">
          <h3 className="text-base sm:text-lg font-extrabold text-[#1E293B] pb-3 border-b border-slate-100">
            PMDC Registration & Practice Details
          </h3>

          {summary?.verification_status === "approved" && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900">
              Note: Modifying your PMDC number or issue/expiry dates after approval automatically resets your status to <strong>Pending Review</strong> for admin re-verification.
            </div>
          )}

          <form onSubmit={(e) => void handleSaveDetails(e, false)} className="mt-4 space-y-4">
            {saveError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
                ⚠️ {saveError}
              </div>
            )}
            {saveMessage && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                ✓ {saveMessage}
              </div>
            )}

            <div>
              <label htmlFor="verif-pmdc" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                PMDC Registration Number <span className="text-rose-500">*</span>
              </label>
              <input
                id="verif-pmdc"
                type="text"
                required
                maxLength={32}
                value={pmdcNumber}
                onChange={(e) => setPmdcNumber(e.target.value)}
                placeholder="e.g. 12345-P"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2 text-base sm:text-sm uppercase text-[#1E293B] outline-none focus:border-[#0F766E] focus:bg-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="verif-issue" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  PMDC Issue Date
                </label>
                <input
                  id="verif-issue"
                  type="date"
                  value={pmdcIssueDate}
                  onChange={(e) => setPmdcIssueDate(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2 text-base sm:text-sm text-[#1E293B] outline-none focus:border-[#0F766E] focus:bg-white"
                />
              </div>
              <div>
                <label htmlFor="verif-expiry" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  PMDC Expiry Date
                </label>
                <input
                  id="verif-expiry"
                  type="date"
                  value={pmdcExpiryDate}
                  onChange={(e) => setPmdcExpiryDate(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2 text-base sm:text-sm text-[#1E293B] outline-none focus:border-[#0F766E] focus:bg-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="verif-spec" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Specialization <span className="text-rose-500">*</span>
                </label>
                <select
                  id="verif-spec"
                  value={specializationId}
                  onChange={(e) => setSpecializationId(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-base sm:text-sm text-[#1E293B]"
                >
                  <option value="">Select specialization</option>
                  {specializations.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="verif-area" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Peshawar Service Area <span className="text-rose-500">*</span>
                </label>
                <select
                  id="verif-area"
                  value={areaId}
                  onChange={(e) => setAreaId(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-base sm:text-sm text-[#1E293B]"
                >
                  <option value="">Select Peshawar area</option>
                  {areas.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="verif-qual" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Qualification <span className="text-rose-500">*</span>
              </label>
              <input
                id="verif-qual"
                type="text"
                required
                value={qualification}
                onChange={(e) => setQualification(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2 text-base sm:text-sm text-[#1E293B]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="verif-clinic" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Clinic Name <span className="text-rose-500">*</span>
                </label>
                <input
                  id="verif-clinic"
                  type="text"
                  required
                  value={clinicName}
                  onChange={(e) => setClinicName(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2 text-base sm:text-sm text-[#1E293B]"
                />
              </div>
              <div>
                <label htmlFor="verif-address" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Clinic Address <span className="text-rose-500">*</span>
                </label>
                <input
                  id="verif-address"
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2 text-base sm:text-sm text-[#1E293B]"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5 pt-2">
              <button
                type="submit"
                disabled={saving || isUnderReview}
                className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white transition disabled:opacity-55 cursor-pointer"
              >
                {saving ? "Saving..." : "Save Verification Details"}
              </button>

              {statusVal !== "approved" && (
                <button
                  type="button"
                  disabled={saving || submittingApplication || isUnderReview}
                  onClick={() => void handleSubmitApplication()}
                  className="min-h-[44px] rounded-xl bg-amber-600 hover:bg-amber-700 px-5 py-2.5 text-xs sm:text-sm font-bold text-white transition disabled:opacity-55 cursor-pointer"
                >
                  {submittingApplication
                    ? "Submitting..."
                    : canResubmit
                    ? "Resubmit for Review"
                    : hasPmdcCert
                    ? "Submit Application for Review"
                    : "Upload PMDC Cert to Submit"}
                </button>
              )}
            </div>
          </form>
        </section>

        {/* Private Documents Center */}
        <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs space-y-5">
          <div className="pb-3 border-b border-slate-100">
            <h3 className="text-base sm:text-lg font-extrabold text-[#1E293B]">
              Private Verification Documents
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload your PMDC certificate and supporting documents (PDF, JPG, PNG, WEBP — max 4 MB). Stored privately for administrator verification only.
            </p>
          </div>

          {uploadError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
              ⚠️ {uploadError}
            </div>
          )}
          {uploadMessage && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
              ✓ {uploadMessage}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <select
              aria-label="Document type"
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
              className="flex-1 min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2 text-base sm:text-sm text-[#1E293B]"
            >
              {Object.entries(DOC_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>

            <label
              className={`min-h-[44px] inline-flex items-center justify-center rounded-xl border px-4 py-2 text-xs sm:text-sm font-bold whitespace-nowrap ${
                isUnderReview || uploading
                  ? "bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed"
                  : "bg-teal-50 border-teal-200 hover:bg-teal-100 text-[#0F766E] cursor-pointer"
              }`}
            >
              {uploading ? "Uploading..." : "Upload File"}
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                disabled={uploading || isUnderReview}
                onChange={(e) => void handleUploadFile(e)}
                className="sr-only"
              />
            </label>
          </div>

          {/* Documents List */}
          <div className="space-y-2.5">
            {documents.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                No documents uploaded yet. Please upload your <strong>PMDC Registration Certificate</strong>.
              </div>
            ) : (
              documents.map((doc) => (
                <div
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50/70 p-3.5"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#1E293B]">
                      {DOC_TYPE_LABELS[doc.document_type] || doc.document_type}
                    </p>
                    <p className="text-[11px] text-slate-500 truncate max-w-xs">
                      {doc.original_filename} • {Math.round(doc.file_size_bytes / 1024)} KB • {formatDate(doc.created_at)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={previewLoading}
                      onClick={() => void handlePreviewDoc(doc)}
                      className="rounded-lg bg-white border border-slate-200 hover:bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
                    >
                      View
                    </button>
                    <button
                      type="button"
                      disabled={removingDocId === doc.id || isUnderReview}
                      onClick={() => handleRemoveDoc(doc.id)}
                      className="rounded-lg bg-rose-50 hover:bg-rose-100 px-3 py-1.5 text-xs font-bold text-rose-700 cursor-pointer disabled:opacity-50"
                    >
                      {removingDocId === doc.id ? "Removing..." : "Remove"}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Audit Timeline */}
          {auditLogs.length > 0 && (
            <div className="pt-4 border-t border-slate-100">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                Verification History
              </h4>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {auditLogs.map((log) => (
                  <div key={log.id} className="rounded-xl bg-slate-50 p-2.5 text-[11px] text-slate-600">
                    <div className="flex items-center justify-between gap-2 font-bold text-slate-800">
                      <span className="capitalize">{log.action.replace(/_/g, " ")}</span>
                      <span className="text-[10px] font-normal text-slate-400">
                        {formatDate(log.created_at)}
                      </span>
                    </div>
                    {log.reason && <p className="mt-0.5 text-slate-600">{log.reason}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Private Document Preview Modal */}
      {previewDoc && (
        <div
          ref={previewDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70"
          role="dialog"
          aria-modal="true"
          aria-labelledby={previewTitleId}
          onClick={(e) => {
            if (e.target === e.currentTarget) closePreviewDoc();
          }}
        >
          <div
            className="w-full max-w-3xl max-h-[90vh] rounded-2xl bg-white p-4 sm:p-5 flex flex-col gap-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-2">
              <h4
                id={previewTitleId}
                className="text-sm font-bold text-slate-800 truncate"
              >
                {previewDoc.filename}
              </h4>
              <button
                type="button"
                onClick={closePreviewDoc}
                aria-label="Close document preview"
                className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="flex-1 overflow-auto min-h-[300px] flex items-center justify-center bg-slate-50 rounded-xl p-2">
              {previewDoc.mimeType === "application/pdf" ? (
                <iframe
                  src={previewDoc.objectUrl}
                  title={previewDoc.filename}
                  className="w-full h-[65vh] rounded-lg border-0"
                />
              ) : (
                <Image
                  src={previewDoc.objectUrl}
                  alt={previewDoc.filename}
                  width={900}
                  height={700}
                  unoptimized
                  className="max-h-[65vh] w-auto object-contain rounded-lg"
                />
              )}
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        isOpen={pendingRemoveDocId !== null}
        title="Remove Verification Document"
        message="Remove this verification document from your active submission?"
        confirmLabel="Remove Document"
        loadingLabel="Removing..."
        variant="destructive"
        loading={removingDocId !== null}
        error={removeConfirmError}
        onCancel={() => {
          if (removingDocId !== null) return;
          setPendingRemoveDocId(null);
          setRemoveConfirmError("");
        }}
        onConfirm={executeRemoveDoc}
      />
    </div>
  );
}
