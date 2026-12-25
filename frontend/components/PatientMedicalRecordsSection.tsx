"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { formatDate, getTodayString } from "@/lib/api";
import {
  ALLOWED_MEDICAL_RECORD_TYPES,
  createPatientMedicalRecord,
  deletePatientMedicalRecord,
  fetchAuthenticatedPrivateFileBlob,
  formatFileSize,
  formatPktDateTime,
  formatRecordTypeLabel,
  getPatientMedicalRecord,
  listPatientMedicalRecords,
  updatePatientMedicalRecord,
  validateMedicalUploadFile,
  type FamilyMember,
  type MedicalRecord,
} from "@/lib/clinicalApi";
import {
  PrivateDocumentPreviewModal,
  type PrivatePreviewState,
} from "./PrivateDocumentPreviewModal";
import { useModalAccessibility } from "@/lib/useModalAccessibility";

export function PatientMedicalRecordsSection({
  familyMembers,
  onUnauthorized,
}: {
  familyMembers: FamilyMember[];
  onUnauthorized: (reason?: string) => void;
}) {
  const [records, setRecords] = useState<MedicalRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  // Filters
  const [scopeFilter, setScopeFilter] = useState<string>("all"); // "all" | "self" | "member:<id>"
  const [typeFilter, setTypeFilter] = useState<string>("");

  // Create/Edit modal state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<MedicalRecord | null>(null);
  const [title, setTitle] = useState("");
  const [recordType, setRecordType] = useState<string>("lab_report");
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [recordDate, setRecordDate] = useState("");
  const [facilityName, setFacilityName] = useState("");
  const [notes, setNotes] = useState("");
  const [shareWithDoctors, setShareWithDoctors] = useState(true);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Detail modal, delete confirm & private file preview
  const [detailRecord, setDetailRecord] = useState<MedicalRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MedicalRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [previewState, setPreviewState] = useState<PrivatePreviewState | null>(null);
  const [fileLoadingId, setFileLoadingId] = useState<number | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const detailCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const deleteCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);

  const todayPkt = getTodayString();

  const revokePreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      revokePreviewUrl();
    };
  }, [revokePreviewUrl]);

  const loadRecords = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;

    setLoading(true);
    setError("");
    const filters: {
      familyMemberScope: "all" | "self" | "member";
      familyMemberId?: number;
      recordType?: string;
      signal?: AbortSignal;
    } = {
      familyMemberScope:
        scopeFilter === "self"
          ? "self"
          : scopeFilter.startsWith("member:")
            ? "member"
            : "all",
      signal: controller.signal,
    };
    if (scopeFilter.startsWith("member:")) {
      filters.familyMemberId = Number(scopeFilter.replace("member:", ""));
    }
    if (typeFilter) {
      filters.recordType = typeFilter;
    }

    const res = await listPatientMedicalRecords(filters);
    if (controller.signal.aborted || (!res.ok && res.aborted)) {
      return;
    }
    if (!res.ok) {
      setLoading(false);
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setError(res.message);
      return;
    }

    setRecords(res.data.records || []);
    setTotal(res.data.total ?? 0);
    setLoading(false);
  }, [scopeFilter, typeFilter, onUnauthorized]);

  useEffect(() => {
    void Promise.resolve().then(() => loadRecords());
    return () => {
      listAbortRef.current?.abort();
    };
  }, [loadRecords]);

  const resetForm = useCallback(() => {
    setEditingRecord(null);
    setTitle("");
    setRecordType("lab_report");
    setSelectedMemberId("");
    setRecordDate("");
    setFacilityName("");
    setNotes("");
    setShareWithDoctors(true);
    setSelectedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setFormError("");
  }, []);

  const handleCloseFormModal = useCallback(() => {
    if (submitting) return;
    setIsFormOpen(false);
    resetForm();
  }, [submitting, resetForm]);

  const handleCloseDetailModal = useCallback(() => {
    if (previewState || deleteTarget) return;
    detailAbortRef.current?.abort();
    setDetailRecord(null);
    setDetailLoading(false);
  }, [previewState, deleteTarget]);

  const handleCloseDeleteModal = useCallback(() => {
    if (deleting) return;
    setDeleteTarget(null);
  }, [deleting]);

  const {
    dialogRef: formDialogRef,
    titleId: formTitleId,
  } = useModalAccessibility({
    isOpen: isFormOpen,
    onClose: handleCloseFormModal,
    disabled: submitting,
    initialFocusRef: titleInputRef,
  });

  const {
    dialogRef: detailDialogRef,
    titleId: detailTitleId,
  } = useModalAccessibility({
    isOpen: Boolean(detailRecord),
    onClose: handleCloseDetailModal,
    disabled: Boolean(previewState) || Boolean(deleteTarget),
    initialFocusRef: detailCloseBtnRef,
  });

  const {
    dialogRef: deleteDialogRef,
    titleId: deleteTitleId,
    descriptionId: deleteDescriptionId,
  } = useModalAccessibility({
    isOpen: Boolean(deleteTarget),
    onClose: handleCloseDeleteModal,
    disabled: deleting,
    initialFocusRef: deleteCancelBtnRef,
  });

  const openAddModal = () => {
    resetForm();
    setIsFormOpen(true);
  };

  const openEditModal = (rec: MedicalRecord) => {
    setEditingRecord(rec);
    setTitle(rec.title);
    setRecordType(rec.record_type);
    setSelectedMemberId(rec.family_member_id ? String(rec.family_member_id) : "");
    setRecordDate(rec.record_date ? String(rec.record_date).slice(0, 10) : "");
    setFacilityName(rec.facility_name || "");
    setNotes(rec.notes || "");
    setShareWithDoctors(Boolean(rec.share_with_doctors));
    setSelectedFile(null);
    setFormError("");
    setIsFormOpen(true);
  };

  const handleOpenDetails = async (rec: MedicalRecord) => {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setDetailRecord(rec);
    setDetailLoading(true);
    const res = await getPatientMedicalRecord(rec.id, controller.signal);
    if (controller.signal.aborted || (!res.ok && res.aborted)) {
      return;
    }
    setDetailLoading(false);
    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setError(res.message);
      return;
    }
    setDetailRecord(res.data.record);
  };

  const handleViewPrivateFile = async (rec: MedicalRecord) => {
    setError("");
    setFileLoadingId(rec.id);
    const res = await fetchAuthenticatedPrivateFileBlob(
      `/api/patient/medical-records/${rec.id}/file`
    );
    setFileLoadingId(null);

    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setError(res.message);
      return;
    }

    revokePreviewUrl();
    const objectUrl = URL.createObjectURL(res.blob);
    previewUrlRef.current = objectUrl;
    setPreviewState({
      filename: rec.original_filename || res.filename,
      mimeType: rec.mime_type || res.contentType,
      objectUrl,
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError("");
    setSuccessMsg("");

    const trimmedTitle = title.trim();
    if (trimmedTitle.length < 2 || trimmedTitle.length > 160) {
      setFormError("Record title must be between 2 and 160 characters.");
      return;
    }

    if (recordDate && recordDate > todayPkt) {
      setFormError("Record date cannot be in the future.");
      return;
    }

    const trimmedNotes = notes.trim();
    if (!editingRecord && !selectedFile && !trimmedNotes) {
      setFormError("Please enter clinical notes or attach a medical file (PDF, JPG, PNG, or WEBP).");
      return;
    }
    if (editingRecord && !editingRecord.has_file && !trimmedNotes) {
      setFormError("Notes cannot be blank on a record without an attached file.");
      return;
    }

    if (selectedFile) {
      const check = validateMedicalUploadFile(selectedFile);
      if (!check.ok) {
        setFormError(check.message);
        return;
      }
    }

    setSubmitting(true);
    try {
      if (editingRecord) {
        const res = await updatePatientMedicalRecord(editingRecord.id, {
          title: trimmedTitle,
          record_type: recordType,
          record_date: recordDate || null,
          facility_name: facilityName.trim() || null,
          notes: trimmedNotes || null,
          share_with_doctors: shareWithDoctors,
        });
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setFormError(res.message);
          return;
        }
        setSuccessMsg("Medical record updated successfully.");
      } else {
        const res = await createPatientMedicalRecord({
          title: trimmedTitle,
          record_type: recordType,
          family_member_id: selectedMemberId ? Number(selectedMemberId) : null,
          record_date: recordDate || null,
          facility_name: facilityName.trim() || null,
          notes: trimmedNotes || null,
          share_with_doctors: shareWithDoctors,
          file: selectedFile,
        });
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setFormError(res.message);
          return;
        }
        setSuccessMsg("Medical record saved securely.");
      }

      setIsFormOpen(false);
      resetForm();
      await loadRecords();
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setError("");
    const res = await deletePatientMedicalRecord(deleteTarget.id);
    setDeleting(false);

    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setError(res.message);
      return;
    }

    if (detailRecord?.id === deleteTarget.id) {
      setDetailRecord(null);
    }
    setDeleteTarget(null);
    setSuccessMsg("Medical record hidden from your active records list.");
    await loadRecords();
  };

  const activeMembers = familyMembers.filter((m) => m.is_active);

  return (
    <section className="space-y-5" aria-labelledby="medical-records-heading">
      {/* Header & Controls */}
      <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-2xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2
            id="medical-records-heading"
            className="text-lg sm:text-xl font-extrabold text-[#1E293B]"
          >
            Personal &amp; Family Medical Records
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Store lab reports, scans, discharge summaries, and notes privately. Choose whether doctors can view each record during confirmed appointments.
          </p>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-3 text-xs sm:text-sm font-bold text-white shadow-sm transition cursor-pointer min-h-[44px] shrink-0"
        >
          <span>+ Add Medical Record</span>
        </button>
      </div>

      {/* Filters */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-4 flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1 min-w-[180px]">
          <label
            htmlFor="mr-scope-filter"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Filter by Profile
          </label>
          <select
            id="mr-scope-filter"
            value={scopeFilter}
            onChange={(e) => setScopeFilter(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-800 focus:border-[#0F766E] focus:outline-none min-h-[42px]"
          >
            <option value="all">All Profiles (Myself &amp; Family)</option>
            <option value="self">Myself Only</option>
            {familyMembers.map((m) => (
              <option key={m.id} value={`member:${m.id}`}>
                {m.full_name} ({m.relationship}
                {m.is_active ? "" : " - Inactive"})
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 min-w-[180px]">
          <label
            htmlFor="mr-type-filter"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Filter by Record Type
          </label>
          <select
            id="mr-type-filter"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs sm:text-sm font-medium text-slate-800 focus:border-[#0F766E] focus:outline-none min-h-[42px]"
          >
            <option value="">All Record Types</option>
            {ALLOWED_MEDICAL_RECORD_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => void loadRecords()}
          className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 cursor-pointer min-h-[42px]"
        >
          Refresh ({total})
        </button>
      </div>

      {/* Feedback Alerts */}
      {successMsg && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800 flex items-center justify-between gap-2"
        >
          <span>{successMsg}</span>
          <button
            type="button"
            onClick={() => setSuccessMsg("")}
            className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800 flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadRecords()}
            className="rounded-lg bg-rose-700 hover:bg-rose-800 px-3 py-1.5 text-xs font-bold text-white cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Records List */}
      {loading ? (
        <div className="rounded-3xl border border-slate-200/80 bg-white p-10 text-center">
          <div className="mx-auto mb-3 h-9 w-9 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
          <p className="text-xs sm:text-sm font-semibold text-slate-600">
            Loading medical records...
          </p>
        </div>
      ) : records.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-base font-bold text-slate-800">
            No medical records match your current selection
          </p>
          <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-md mx-auto">
            Upload previous lab reports, hospital summaries, or personal health notes so your Peshawar doctors have context during consultations.
          </p>
          <button
            type="button"
            onClick={openAddModal}
            className="mt-5 inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white cursor-pointer"
          >
            + Add Your First Record
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {records.map((rec) => (
            <article
              key={rec.id}
              className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs flex flex-col justify-between gap-4"
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[11px] font-bold text-[#0F766E]">
                    {formatRecordTypeLabel(rec.record_type)}
                  </span>
                  <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                    {rec.family_member_name
                      ? `${rec.family_member_name} (${rec.family_member_relationship || "family"})`
                      : "Myself"}
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                      rec.share_with_doctors
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-amber-50 border-amber-200 text-amber-800"
                    }`}
                  >
                    {rec.share_with_doctors ? "Shared with Doctors" : "Private (Hidden from Doctors)"}
                  </span>
                </div>

                <div>
                  <h3 className="text-base font-extrabold text-slate-900 break-words">
                    {rec.title}
                  </h3>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 mt-1">
                    {rec.record_date && (
                      <span>Date: {formatDate(rec.record_date)}</span>
                    )}
                    {rec.facility_name && <span>Facility: {rec.facility_name}</span>}
                  </div>
                </div>

                {rec.notes && (
                  <p className="text-xs text-slate-600 line-clamp-3 bg-slate-50 rounded-xl p-3 border border-slate-100">
                    {rec.notes}
                  </p>
                )}

                {rec.has_file && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs">
                    <span className="font-semibold text-slate-700 truncate">
                      📎 {rec.original_filename || "Private Attachment"}{" "}
                      {rec.file_size_bytes ? `(${formatFileSize(rec.file_size_bytes)})` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleViewPrivateFile(rec)}
                      disabled={fileLoadingId === rec.id}
                      className="text-xs font-bold text-[#0F766E] hover:underline shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {fileLoadingId === rec.id ? "Opening..." : "View Private File"}
                    </button>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleOpenDetails(rec)}
                  className="rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700 cursor-pointer min-h-[38px]"
                >
                  Details
                </button>
                <button
                  type="button"
                  onClick={() => openEditModal(rec)}
                  className="rounded-xl border border-teal-200 bg-teal-50/60 hover:bg-teal-100 px-3.5 py-2 text-xs font-bold text-[#0F766E] cursor-pointer min-h-[38px]"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(rec)}
                  className="rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3.5 py-2 text-xs font-bold text-rose-700 cursor-pointer min-h-[38px]"
                >
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Add / Edit Medical Record Modal */}
      {isFormOpen && (
        <div
          ref={formDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby={formTitleId}
        >
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl sm:rounded-3xl bg-white border border-slate-200 p-5 sm:p-7 shadow-2xl">
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <h3 id={formTitleId} className="text-lg font-extrabold text-slate-900">
                {editingRecord ? "Edit Medical Record" : "Add Medical Record"}
              </h3>
              <button
                type="button"
                onClick={handleCloseFormModal}
                className="rounded-xl bg-slate-100 hover:bg-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {formError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800"
                >
                  {formError}
                </div>
              )}

              <div>
                <label htmlFor="mr-title" className="block text-xs font-bold text-slate-700 mb-1">
                  Record Title *
                </label>
                <input
                  ref={titleInputRef}
                  id="mr-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={160}
                  placeholder="e.g., CBC Blood Test - Hayatabad Medical Complex"
                  required
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="mr-type" className="block text-xs font-bold text-slate-700 mb-1">
                    Record Type *
                  </label>
                  <select
                    id="mr-type"
                    value={recordType}
                    onChange={(e) => setRecordType(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  >
                    {ALLOWED_MEDICAL_RECORD_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="mr-date" className="block text-xs font-bold text-slate-700 mb-1">
                    Record Date (PKT)
                  </label>
                  <input
                    id="mr-date"
                    type="date"
                    max={todayPkt}
                    value={recordDate}
                    onChange={(e) => setRecordDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  />
                </div>
              </div>

              {!editingRecord && (
                <div>
                  <label htmlFor="mr-member" className="block text-xs font-bold text-slate-700 mb-1">
                    Who is this record for?
                  </label>
                  <select
                    id="mr-member"
                    value={selectedMemberId}
                    onChange={(e) => setSelectedMemberId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  >
                    <option value="">Myself (Primary Patient Profile)</option>
                    {activeMembers.map((m) => (
                      <option key={m.id} value={String(m.id)}>
                        {m.full_name} ({m.relationship})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="mr-facility" className="block text-xs font-bold text-slate-700 mb-1">
                  Hospital / Lab / Clinic Name (Optional)
                </label>
                <input
                  id="mr-facility"
                  type="text"
                  value={facilityName}
                  onChange={(e) => setFacilityName(e.target.value)}
                  maxLength={160}
                  placeholder="e.g., Rehman Medical Institute, Peshawar"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="mr-notes" className="block text-xs font-bold text-slate-700 mb-1">
                  Clinical Notes {editingRecord || selectedFile ? "(Optional)" : "(Required if no file attached)"}
                </label>
                <textarea
                  id="mr-notes"
                  rows={3}
                  maxLength={4000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Write relevant findings, lab values, or doctor instructions..."
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              {!editingRecord && (
                <div>
                  <label htmlFor="mr-file" className="block text-xs font-bold text-slate-700 mb-1">
                    Private Document Upload (PDF, JPG, PNG, WEBP — max 4 MB)
                  </label>
                  <input
                    id="mr-file"
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp"
                    onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                    className="w-full text-xs text-slate-600 file:mr-3 file:rounded-xl file:border-0 file:bg-teal-50 file:px-4 file:py-2 file:text-xs file:font-bold file:text-[#0F766E] hover:file:bg-teal-100"
                  />
                  {selectedFile && (
                    <p className="text-[11px] text-slate-500 mt-1">
                      Selected: {selectedFile.name} ({formatFileSize(selectedFile.size)})
                    </p>
                  )}
                </div>
              )}

              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shareWithDoctors}
                  onChange={(e) => setShareWithDoctors(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong className="block text-slate-900">Share with my consulting doctors</strong>
                  Allow verified doctors with a confirmed/completed appointment for this profile to review this record.
                </span>
              </label>

              <div className="pt-2 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleCloseFormModal}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 cursor-pointer min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white cursor-pointer disabled:opacity-50 min-h-[44px]"
                >
                  {submitting
                    ? "Saving..."
                    : editingRecord
                      ? "Save Changes"
                      : "Save Medical Record"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {detailRecord && (
        <div
          ref={detailDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby={detailTitleId}
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl sm:rounded-3xl bg-white border border-slate-200 p-5 sm:p-7 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                  {formatRecordTypeLabel(detailRecord.record_type)}
                </span>
                <h3 id={detailTitleId} className="text-lg font-extrabold text-slate-900 mt-0.5">
                  {detailRecord.title}
                </h3>
              </div>
              <button
                ref={detailCloseBtnRef}
                type="button"
                onClick={handleCloseDetailModal}
                className="rounded-xl bg-slate-100 hover:bg-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Close
              </button>
            </div>

            {detailLoading ? (
              <p className="text-xs text-slate-500">Refreshing details...</p>
            ) : (
              <div className="space-y-3 text-xs text-slate-700">
                <p>
                  <strong>Profile:</strong>{" "}
                  {detailRecord.family_member_name
                    ? `${detailRecord.family_member_name} (${detailRecord.family_member_relationship || "family"})`
                    : "Myself"}
                </p>
                {detailRecord.record_date && (
                  <p>
                    <strong>Record Date:</strong> {formatDate(detailRecord.record_date)}
                  </p>
                )}
                {detailRecord.facility_name && (
                  <p>
                    <strong>Facility:</strong> {detailRecord.facility_name}
                  </p>
                )}
                <p>
                  <strong>Doctor Sharing:</strong>{" "}
                  {detailRecord.share_with_doctors
                    ? "Enabled for authorized appointments"
                    : "Private (not shared with doctors)"}
                </p>
                <p>
                  <strong>Added:</strong> {formatPktDateTime(detailRecord.created_at)}
                </p>
                {detailRecord.notes && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 whitespace-pre-line">
                    {detailRecord.notes}
                  </div>
                )}
                {detailRecord.has_file && (
                  <button
                    type="button"
                    onClick={() => void handleViewPrivateFile(detailRecord)}
                    className="w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white cursor-pointer min-h-[42px]"
                  >
                    Open Private File ({detailRecord.original_filename || "Attachment"})
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Soft Delete Confirmation Dialog */}
      {deleteTarget && (
        <div
          ref={deleteDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={deleteTitleId}
          aria-describedby={deleteDescriptionId}
        >
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl space-y-4">
            <h3 id={deleteTitleId} className="text-base font-extrabold text-slate-900">
              Delete Medical Record?
            </h3>
            <p id={deleteDescriptionId} className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Deleting <strong>&ldquo;{deleteTarget.title}&rdquo;</strong> hides it from your active medical records list and removes it from future doctor consultations while keeping a soft-deleted audit record for safety.
            </p>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
              <button
                ref={deleteCancelBtnRef}
                type="button"
                onClick={handleCloseDeleteModal}
                disabled={deleting}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 cursor-pointer min-h-[42px]"
              >
                Keep Record
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50 min-h-[42px]"
              >
                {deleting ? "Removing..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      <PrivateDocumentPreviewModal
        preview={previewState}
        onClose={() => {
          revokePreviewUrl();
          setPreviewState(null);
        }}
      />
    </section>
  );
}
