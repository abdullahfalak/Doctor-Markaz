"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { formatDate, formatTime, getTodayString } from "@/lib/api";
import {
  amendDoctorPrescription,
  createDoctorAppointmentPrescription,
  fetchAuthenticatedPrivateFileBlob,
  formatFileSize,
  formatPktDateTime,
  formatRecordTypeLabel,
  formatRelationshipLabel,
  getDoctorAppointmentMedicalContext,
  getDoctorPrescriptionVersions,
  resolveDoctorPrescriptionFromContextResult,
  voidDoctorPrescription,
  type DoctorAppointmentMedicalContext,
  type MedicalRecord,
  type PrescribedLabTestItem,
  type Prescription,
  type PrescriptionItem,
  type PrescriptionVersion,
  type PrescriptionVitals,
} from "@/lib/clinicalApi";
import { PrescriptionVersionHistoryPanel } from "./PrescriptionVersionHistoryPanel";
import {
  PrivateDocumentPreviewModal,
  type PrivatePreviewState,
} from "./PrivateDocumentPreviewModal";
import { useModalAccessibility } from "@/lib/useModalAccessibility";

type ComposerItemForm = {
  medicine_name: string;
  strength: string;
  dosage: string;
  frequency: string;
  duration: string;
  route: string;
  timing_instruction: string;
  notes: string;
};

type ComposerLabTestForm = {
  test_name: string;
  sample_type: string;
  notes: string;
};

const EMPTY_ITEM: ComposerItemForm = {
  medicine_name: "",
  strength: "",
  dosage: "",
  frequency: "",
  duration: "",
  route: "",
  timing_instruction: "",
  notes: "",
};

const EMPTY_LAB_TEST: ComposerLabTestForm = {
  test_name: "",
  sample_type: "",
  notes: "",
};

const VITAL_FIELDS = [
  { key: "bp_systolic", label: "BP Systolic (mmHg)", placeholder: "120", min: 40, max: 300 },
  { key: "bp_diastolic", label: "BP Diastolic (mmHg)", placeholder: "80", min: 20, max: 200 },
  { key: "pulse", label: "Pulse (bpm)", placeholder: "72", min: 20, max: 250 },
  { key: "temperature_f", label: "Temp (°F)", placeholder: "98.6", min: 85, max: 113 },
  { key: "spo2", label: "SpO2 (%)", placeholder: "98", min: 40, max: 100 },
  { key: "weight_kg", label: "Weight (kg)", placeholder: "70", min: 0.5, max: 400 },
  { key: "blood_sugar_mgdl", label: "Blood Sugar (mg/dL)", placeholder: "110", min: 10, max: 1200 },
] as const;

export type ClinicalDrawerTarget = {
  appointmentId: number;
  initialTab: "history" | "prescription" | "versions";
  patientName: string;
};

export function DoctorClinicalDrawer({
  target,
  isDoctorApproved,
  onClose,
  onUnauthorized,
  onPrescriptionSaved,
}: {
  target: ClinicalDrawerTarget | null;
  isDoctorApproved: boolean;
  onClose: () => void;
  onUnauthorized: (reason?: string) => void;
  onPrescriptionSaved?: () => void;
}) {
  if (!target) return null;
  return (
    <DoctorClinicalDrawerContent
      key={`${target.appointmentId}:${target.initialTab}`}
      target={target}
      isDoctorApproved={isDoctorApproved}
      onClose={onClose}
      onUnauthorized={onUnauthorized}
      onPrescriptionSaved={onPrescriptionSaved}
    />
  );
}

function DoctorClinicalDrawerContent({
  target,
  isDoctorApproved,
  onClose,
  onUnauthorized,
  onPrescriptionSaved,
}: {
  target: ClinicalDrawerTarget;
  isDoctorApproved: boolean;
  onClose: () => void;
  onUnauthorized: (reason?: string) => void;
  onPrescriptionSaved?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<"history" | "prescription" | "versions">(
    target.initialTab
  );

  // Context state
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState(
    isDoctorApproved
      ? ""
      : "Only PMDC-verified and approved doctors can access patient medical history or issue prescriptions."
  );
  const [medicalContext, setMedicalContext] =
    useState<DoctorAppointmentMedicalContext | null>(null);

  // Private file preview
  const [previewState, setPreviewState] = useState<PrivatePreviewState | null>(null);
  const [fileLoadingId, setFileLoadingId] = useState<number | null>(null);
  const [fileError, setFileError] = useState("");
  const previewUrlRef = useRef<string | null>(null);
  const closeDrawerBtnRef = useRef<HTMLButtonElement | null>(null);

  // Prescription state & composer
  const [existingRx, setExistingRx] = useState<Prescription | null>(null);
  const [rxLoading, setRxLoading] = useState(false);
  const [rxLoadError, setRxLoadError] = useState("");
  const [chiefComplaint, setChiefComplaint] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [vitals, setVitals] = useState<Record<string, string>>({});
  const [clinicalNotes, setClinicalNotes] = useState("");
  const [generalInstructions, setGeneralInstructions] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");
  const [amendmentReason, setAmendmentReason] = useState("");
  const [items, setItems] = useState<ComposerItemForm[]>([{ ...EMPTY_ITEM }]);
  const [prescribedTests, setPrescribedTests] = useState<ComposerLabTestForm[]>([]);

  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");
  const [previewMode, setPreviewMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingAmendment, setConfirmingAmendment] = useState(false);
  const [isVoidModalOpen, setIsVoidModalOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState("");
  const [voiding, setVoiding] = useState(false);

  // Version history state
  const [versions, setVersions] = useState<PrescriptionVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState("");

  const todayPkt = getTodayString();

  const revokePreviewUrl = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  const clearAllSensitiveState = useCallback(() => {
    setMedicalContext(null);
    setContextError("");
    setFileError("");
    setExistingRx(null);
    setRxLoadError("");
    setChiefComplaint("");
    setDiagnosis("");
    setVitals({});
    setClinicalNotes("");
    setGeneralInstructions("");
    setFollowUpDate("");
    setAmendmentReason("");
    setItems([{ ...EMPTY_ITEM }]);
    setPrescribedTests([]);
    setFormError("");
    setFormSuccess("");
    setPreviewMode(false);
    setConfirmingAmendment(false);
    setIsVoidModalOpen(false);
    setVoidReason("");
    setVoidError("");
    setVersions([]);
    setVersionsError("");
    revokePreviewUrl();
    setPreviewState(null);
  }, [revokePreviewUrl]);

  const handleDrawerRequestClose = useCallback(() => {
    if (previewState) return;
    if (isVoidModalOpen) {
      if (!voiding) {
        setIsVoidModalOpen(false);
        setVoidError("");
      }
      return;
    }
    if (confirmingAmendment) {
      if (!submitting) {
        setConfirmingAmendment(false);
      }
      return;
    }
    if (!submitting && !voiding) {
      clearAllSensitiveState();
      onClose();
    }
  }, [
    previewState,
    isVoidModalOpen,
    voiding,
    confirmingAmendment,
    submitting,
    clearAllSensitiveState,
    onClose,
  ]);

  const {
    dialogRef: drawerDialogRef,
    titleId: drawerTitleId,
    descriptionId: drawerDescriptionId,
  } = useModalAccessibility({
    isOpen: true,
    onClose: handleDrawerRequestClose,
    disabled: Boolean(previewState) || submitting || voiding,
    initialFocusRef: closeDrawerBtnRef,
  });

  useEffect(() => {
    return () => {
      revokePreviewUrl();
    };
  }, [revokePreviewUrl]);

  const populateComposerFromRx = useCallback((rx: Prescription | null) => {
    if (!rx) {
      setChiefComplaint("");
      setDiagnosis("");
      setVitals({});
      setClinicalNotes("");
      setGeneralInstructions("");
      setFollowUpDate("");
      setAmendmentReason("");
      setItems([{ ...EMPTY_ITEM }]);
      setPrescribedTests([]);
      return;
    }
    setChiefComplaint(rx.chief_complaint || "");
    setDiagnosis(rx.diagnosis || "");
    const nextVitals: Record<string, string> = {};
    for (const [k, val] of Object.entries(rx.vitals_json || {})) {
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        nextVitals[k] = String(val);
      }
    }
    setVitals(nextVitals);
    setClinicalNotes(rx.clinical_notes || "");
    setGeneralInstructions(rx.general_instructions || "");
    setFollowUpDate(rx.follow_up_date ? String(rx.follow_up_date).slice(0, 10) : "");
    setAmendmentReason("");
    setItems(
      rx.items && rx.items.length > 0
        ? rx.items.map((it) => ({
            medicine_name: it.medicine_name || "",
            strength: it.strength || "",
            dosage: it.dosage || "",
            frequency: it.frequency || "",
            duration: it.duration || "",
            route: it.route || "",
            timing_instruction: it.timing_instruction || "",
            notes: it.notes || "",
          }))
        : [{ ...EMPTY_ITEM }]
    );
    setPrescribedTests(
      Array.isArray(rx.prescribed_tests)
        ? rx.prescribed_tests.map((t) =>
            typeof t === "string"
              ? { test_name: t, sample_type: "", notes: "" }
              : {
                  test_name: t.test_name || "",
                  sample_type: t.sample_type || "",
                  notes: t.notes || "",
                }
          )
        : []
    );
  }, []);

  const loadVersionsForRx = useCallback(
    async (prescriptionId: number, signal?: AbortSignal) => {
      setVersionsLoading(true);
      setVersionsError("");
      const verRes = await getDoctorPrescriptionVersions(prescriptionId, signal);
      if (signal?.aborted) return;
      setVersionsLoading(false);
      if (!verRes.ok) {
        if (verRes.unauthorized) {
          onUnauthorized(verRes.message);
          return;
        }
        setVersionsError(verRes.message);
        return;
      }
      setVersions(verRes.data.versions || []);
    },
    [onUnauthorized]
  );

  // Fetch clinical workspace cleanly whenever mounted for an authorized appointment
  useEffect(() => {
    if (!isDoctorApproved) {
      return;
    }

    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      setContextLoading(true);
      setRxLoading(true);

      const ctxRes = await getDoctorAppointmentMedicalContext(
        target.appointmentId,
        controller.signal
      );

      if (controller.signal.aborted) return;

      setContextLoading(false);
      setRxLoading(false);

      if (!ctxRes.ok) {
        if (ctxRes.unauthorized) {
          onUnauthorized(ctxRes.message);
          return;
        }
        setContextError(ctxRes.message);
      } else {
        setMedicalContext(ctxRes.data);
      }

      const resolvedRx = resolveDoctorPrescriptionFromContextResult(ctxRes);
      if (resolvedRx.kind === "unauthorized") {
        onUnauthorized(resolvedRx.message);
        return;
      }
      if (resolvedRx.kind === "error") {
        setRxLoadError(resolvedRx.errorMessage);
        return;
      }
      if (resolvedRx.kind === "empty") {
        setRxLoadError("");
        setExistingRx(null);
        populateComposerFromRx(null);
        return;
      }

      setRxLoadError("");
      setExistingRx(resolvedRx.existingRx);
      populateComposerFromRx(resolvedRx.existingRx);
      void loadVersionsForRx(resolvedRx.existingRx.id, controller.signal);
    });

    return () => controller.abort();
  }, [
    target.appointmentId,
    isDoctorApproved,
    populateComposerFromRx,
    loadVersionsForRx,
    onUnauthorized,
  ]);

  const handleOpenDoctorFile = async (rec: MedicalRecord) => {
    if (!target) return;
    setFileError("");
    setFileLoadingId(rec.id);
    const res = await fetchAuthenticatedPrivateFileBlob(
      `/api/doctor/appointments/${target.appointmentId}/medical-records/${rec.id}/file`
    );
    setFileLoadingId(null);

    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setFileError(res.message);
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

  const addMedicineRow = () => {
    if (items.length >= 30) return;
    setItems((prev) => [...prev, { ...EMPTY_ITEM }]);
    setConfirmingAmendment(false);
  };

  const removeMedicineRow = (idx: number) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((_, i) => i !== idx));
    setConfirmingAmendment(false);
  };

  const updateMedicineField = (
    idx: number,
    field: keyof ComposerItemForm,
    value: string
  ) => {
    setItems((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row))
    );
    setConfirmingAmendment(false);
  };

  const addPrescribedTestRow = () => {
    if (prescribedTests.length >= 20) return;
    setPrescribedTests((prev) => [...prev, { ...EMPTY_LAB_TEST }]);
    setConfirmingAmendment(false);
  };

  const removePrescribedTestRow = (idx: number) => {
    setPrescribedTests((prev) => prev.filter((_, i) => i !== idx));
    setConfirmingAmendment(false);
  };

  const updatePrescribedTestField = (
    idx: number,
    field: keyof ComposerLabTestForm,
    value: string
  ) => {
    setPrescribedTests((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row))
    );
    setConfirmingAmendment(false);
  };

  const validateAndBuildPayload = ():
    | {
        ok: true;
        payload: {
          chief_complaint: string | null;
          diagnosis: string | null;
          vitals_json: PrescriptionVitals | null;
          clinical_notes: string | null;
          general_instructions: string | null;
          follow_up_date: string | null;
          amendment_reason?: string | null;
          items: PrescriptionItem[];
          prescribed_tests: PrescribedLabTestItem[];
        };
      }
    | { ok: false; message: string } => {
    if (followUpDate && followUpDate < todayPkt) {
      return { ok: false, message: "Follow-up date cannot be in the past." };
    }

    const sanitizedVitals: PrescriptionVitals = {};
    for (const vf of VITAL_FIELDS) {
      const raw = (vitals[vf.key] || "").trim();
      if (!raw) continue;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < vf.min || num > vf.max) {
        return {
          ok: false,
          message: `${vf.label} must be between ${vf.min} and ${vf.max}.`,
        };
      }
      sanitizedVitals[vf.key] = Number(num.toFixed(2));
    }

    if (items.length === 0) {
      return { ok: false, message: "Add at least one medicine item before saving." };
    }

    const normalizedItems: PrescriptionItem[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const row = items[i];
      const name = row.medicine_name.trim();
      const dosage = row.dosage.trim();
      const frequency = row.frequency.trim();
      const duration = row.duration.trim();
      if (!name || !dosage || !frequency || !duration) {
        return {
          ok: false,
          message: `Medicine #${i + 1}: medicine name, dosage, frequency, and duration are required.`,
        };
      }
      normalizedItems.push({
        medicine_name: name,
        strength: row.strength.trim() || null,
        dosage,
        frequency,
        duration,
        route: row.route.trim() || null,
        timing_instruction: row.timing_instruction.trim() || null,
        notes: row.notes.trim() || null,
      });
    }

    const normalizedTests: PrescribedLabTestItem[] = [];
    for (let i = 0; i < prescribedTests.length; i += 1) {
      const testRow = prescribedTests[i];
      const testName = testRow.test_name.trim();
      if (!testName) {
        return {
          ok: false,
          message: `Prescribed Lab Test #${i + 1}: test name is required or remove the empty row.`,
        };
      }
      normalizedTests.push({
        test_name: testName,
        sample_type: testRow.sample_type.trim() || null,
        notes: testRow.notes.trim() || null,
      });
    }

    return {
      ok: true,
      payload: {
        chief_complaint: chiefComplaint.trim() || null,
        diagnosis: diagnosis.trim() || null,
        vitals_json: Object.keys(sanitizedVitals).length > 0 ? sanitizedVitals : null,
        clinical_notes: clinicalNotes.trim() || null,
        general_instructions: generalInstructions.trim() || null,
        follow_up_date: followUpDate || null,
        ...(existingRx ? { amendment_reason: amendmentReason.trim() || null } : {}),
        items: normalizedItems,
        prescribed_tests: normalizedTests,
      },
    };
  };

  const handleSavePrescription = async (e: FormEvent) => {
    e.preventDefault();
    if (!target || submitting) return;
    if (existingRx?.status === "voided") {
      setFormError("Voided prescriptions cannot be amended.");
      return;
    }

    setFormError("");
    setFormSuccess("");

    const built = validateAndBuildPayload();
    if (!built.ok) {
      setFormError(built.message);
      return;
    }

    // Require explicit confirmation before submitting an amendment
    if (existingRx && !confirmingAmendment) {
      setConfirmingAmendment(true);
      return;
    }

    setSubmitting(true);
    try {
      if (existingRx) {
        const res = await amendDoctorPrescription(existingRx.id, built.payload);
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setFormError(res.message);
          return;
        }
        setExistingRx(res.data.prescription);
        populateComposerFromRx(res.data.prescription);
        setPreviewMode(false);
        setConfirmingAmendment(false);
        setFormSuccess(
          `Prescription amended successfully (Version #${res.data.prescription.version_number || "new"} created; earlier versions preserved).`
        );
        void loadVersionsForRx(res.data.prescription.id);
        onPrescriptionSaved?.();
      } else {
        const res = await createDoctorAppointmentPrescription(
          target.appointmentId,
          built.payload
        );
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setFormError(res.message);
          return;
        }
        setExistingRx(res.data.prescription);
        populateComposerFromRx(res.data.prescription);
        setPreviewMode(false);
        setFormSuccess("Prescription issued successfully (Version #1 saved).");
        void loadVersionsForRx(res.data.prescription.id);
        onPrescriptionSaved?.();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenDraftPreview = () => {
    setFormError("");
    setFormSuccess("");
    const built = validateAndBuildPayload();
    if (!built.ok) {
      setFormError(built.message);
      return;
    }
    setPreviewMode(true);
  };

  const handleConfirmVoid = async () => {
    if (!existingRx || existingRx.status === "voided" || voiding) return;
    const trimmed = voidReason.trim();
    if (trimmed.length < 3 || trimmed.length > 500) {
      setVoidError("Please enter a void reason between 3 and 500 characters.");
      return;
    }

    setVoidError("");
    setFormError("");
    setFormSuccess("");
    setVoiding(true);
    try {
      const res = await voidDoctorPrescription(existingRx.id, { reason: trimmed });
      if (!res.ok) {
        if (res.unauthorized) {
          onUnauthorized(res.message);
          return;
        }
        setVoidError(res.message);
        return;
      }
      setExistingRx(res.data.prescription);
      populateComposerFromRx(res.data.prescription);
      setIsVoidModalOpen(false);
      setConfirmingAmendment(false);
      setVoidReason("");
      setFormSuccess(
        `Prescription voided safely (Version #${res.data.prescription.version_number || "new"} archived; previous versions preserved).`
      );
      void loadVersionsForRx(res.data.prescription.id);
      onPrescriptionSaved?.();
    } finally {
      setVoiding(false);
    }
  };

  if (!target) return null;

  const subject = medicalContext?.subject_patient;
  const isVoided = existingRx?.status === "voided";

  return (
    <div
      ref={drawerDialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby={drawerTitleId}
      aria-describedby={drawerDescriptionId}
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl sm:rounded-3xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-4 sm:px-6 py-4 bg-gradient-to-r from-[#0F766E] to-[#115E59] text-white flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p
              id={drawerDescriptionId}
              className="text-[10px] font-bold uppercase tracking-widest text-teal-100"
            >
              Clinical Consultation Workspace • Appointment #{target.appointmentId}
            </p>
            <h2 id={drawerTitleId} className="text-base sm:text-lg font-extrabold truncate">
              {subject
                ? `${subject.full_name} (${formatRelationshipLabel(subject.relationship)})`
                : target.patientName}
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {existingRx && (
              <Link
                href={`/prescriptions/${existingRx.id}`}
                className="inline-flex items-center justify-center rounded-xl bg-white text-[#0F766E] hover:bg-teal-50 px-3.5 py-2 text-xs font-bold shadow-xs transition min-h-[38px]"
              >
                Print Rx
              </Link>
            )}
            <button
              ref={closeDrawerBtnRef}
              type="button"
              onClick={() => {
                clearAllSensitiveState();
                onClose();
              }}
              className="rounded-xl bg-white/15 hover:bg-white/25 px-3.5 py-2 text-xs font-bold text-white cursor-pointer min-h-[38px] focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Close
            </button>
          </div>
        </div>

        {/* Workspace Navigation Tabs */}
        <div className="border-b border-slate-200 px-4 sm:px-6 bg-slate-50 flex items-center gap-2 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setPreviewMode(false);
              setActiveTab("history");
            }}
            className={`py-3 px-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap cursor-pointer ${
              activeTab === "history"
                ? "border-[#0F766E] text-[#0F766E]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            Patient Medical History
          </button>
          <button
            type="button"
            onClick={() => {
              setPreviewMode(false);
              setActiveTab("prescription");
            }}
            className={`py-3 px-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap cursor-pointer ${
              activeTab === "prescription"
                ? "border-[#0F766E] text-[#0F766E]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {existingRx ? "Prescription & Amendment" : "Write Prescription"}
          </button>
          {existingRx && (
            <button
              type="button"
              onClick={() => {
                setPreviewMode(false);
                setActiveTab("versions");
                void loadVersionsForRx(existingRx.id);
              }}
              className={`py-3 px-3 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap cursor-pointer ${
                activeTab === "versions"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              Version History ({versions.length || 1})
            </button>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 bg-[#F8FAFC]">
          {/* TAB A: MEDICAL CONTEXT & HISTORY */}
          {activeTab === "history" && (
            <div className="space-y-4">
              {contextLoading ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
                  <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
                  <p className="text-xs font-semibold text-slate-600">
                    Loading authorized clinical context...
                  </p>
                </div>
              ) : contextError ? (
                <div
                  role="alert"
                  className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm font-semibold text-rose-800"
                >
                  {contextError}
                </div>
              ) : medicalContext ? (
                <>
                  {/* Subject Patient Profile Banner */}
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-[#0F766E]">
                          {subject?.scope === "family_member"
                            ? `Family Dependent (${formatRelationshipLabel(subject.relationship)})`
                            : "Primary Patient (Self Appointment)"}
                        </span>
                        <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                          {subject?.full_name}
                        </h3>
                      </div>
                      <div className="text-xs text-slate-600 flex flex-wrap gap-2">
                        {subject?.age_years !== null && subject?.age_years !== undefined && (
                          <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold">
                            Age: {subject.age_years} yrs
                          </span>
                        )}
                        {subject?.gender && (
                          <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold capitalize">
                            {subject.gender}
                          </span>
                        )}
                        {subject?.blood_group && (
                          <span className="rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1 font-bold text-rose-800">
                            Blood: {subject.blood_group}
                          </span>
                        )}
                      </div>
                    </div>

                    {medicalContext.appointment.reason && (
                      <p className="text-xs text-slate-600 bg-slate-50 rounded-xl p-3 border border-slate-100">
                        <strong>Appointment Reason: </strong>
                        {medicalContext.appointment.reason}
                      </p>
                    )}

                    {(subject?.allergies_summary || subject?.chronic_conditions_summary) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        {subject.allergies_summary && (
                          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-900">
                            <strong className="block mb-0.5">Allergies:</strong>
                            {subject.allergies_summary}
                          </div>
                        )}
                        {subject.chronic_conditions_summary && (
                          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                            <strong className="block mb-0.5">Chronic Conditions:</strong>
                            {subject.chronic_conditions_summary}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {fileError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800"
                    >
                      {fileError}
                    </div>
                  )}

                  {medicalContext.records_access_restricted ? (
                    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs sm:text-sm text-amber-900 font-medium">
                      Historical medical record sharing is currently disabled for this family member profile (`can_view_records` is turned off).
                    </div>
                  ) : (
                    <>
                      {/* Shared Medical Records */}
                      <div className="space-y-2.5">
                        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                          Shared Medical Records ({medicalContext.records.length})
                        </h4>
                        {medicalContext.records.length === 0 ? (
                          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
                            No shared medical records uploaded for this patient profile.
                          </div>
                        ) : (
                          <div className="space-y-2.5">
                            {medicalContext.records.map((rec) => (
                              <div
                                key={rec.id}
                                className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <span className="inline-block rounded-full bg-teal-50 border border-teal-200 px-2 py-0.5 text-[10px] font-bold text-[#0F766E] mr-2">
                                      {formatRecordTypeLabel(rec.record_type)}
                                    </span>
                                    <strong className="text-sm text-slate-900">{rec.title}</strong>
                                  </div>
                                  <span className="text-slate-500">
                                    {rec.record_date ? formatDate(rec.record_date) : formatPktDateTime(rec.created_at)}
                                  </span>
                                </div>
                                {rec.facility_name && (
                                  <p className="text-slate-500">Facility: {rec.facility_name}</p>
                                )}
                                {rec.notes && (
                                  <p className="rounded-xl bg-slate-50 border border-slate-100 p-2.5 text-slate-700 whitespace-pre-line">
                                    {rec.notes}
                                  </p>
                                )}
                                {rec.has_file && (
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenDoctorFile(rec)}
                                    disabled={fileLoadingId === rec.id}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 hover:bg-teal-100 px-3.5 py-2 text-xs font-bold text-[#0F766E] cursor-pointer disabled:opacity-50"
                                  >
                                    <span>
                                      {fileLoadingId === rec.id
                                        ? "Opening Private File..."
                                        : `View Private File (${rec.original_filename || "Attachment"}${rec.file_size_bytes ? ` • ${formatFileSize(rec.file_size_bytes)}` : ""})`}
                                    </span>
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Prior Prescriptions Summary */}
                      <div className="space-y-2.5">
                        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                          Previous Prescriptions You Issued ({medicalContext.prior_prescriptions.length})
                        </h4>
                        {medicalContext.prior_prescriptions.length === 0 ? (
                          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-5 text-center text-xs text-slate-500">
                            No prior prescriptions recorded with you for this profile.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {medicalContext.prior_prescriptions.map((prx) => (
                              <div
                                key={prx.id}
                                className="rounded-2xl border border-slate-200 bg-white p-3.5 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                              >
                                <div>
                                  <p className="font-bold text-slate-900">
                                    {prx.diagnosis || "Consultation Prescription"}{" "}
                                    <span className="text-[10px] uppercase text-slate-500">
                                      ({prx.status})
                                    </span>
                                  </p>
                                  <p className="text-slate-500">
                                    {prx.appointment_date ? formatDate(prx.appointment_date) : ""} •{" "}
                                    {(prx.items || []).map((i) => i.medicine_name).join(", ")}
                                  </p>
                                </div>
                                <Link
                                  href={`/prescriptions/${prx.id}`}
                                  className="text-xs font-bold text-[#0F766E] hover:underline shrink-0"
                                >
                                  Inspect / Print →
                                </Link>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </>
              ) : null}
            </div>
          )}

          {/* TAB B: PRESCRIPTION COMPOSER & AMENDMENT */}
          {activeTab === "prescription" && (
            <div className="space-y-4">
              {!isDoctorApproved ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm font-semibold text-rose-800">
                  {contextError ||
                    "Only PMDC-verified and approved doctors can issue or amend prescriptions."}
                </div>
              ) : rxLoading ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs font-semibold text-slate-600">
                  Checking prescription status...
                </div>
              ) : rxLoadError ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-800">
                  {rxLoadError}
                </div>
              ) : previewMode && !isVoided ? (
                <div
                  data-testid="doctor-prescription-draft-preview"
                  className="rounded-2xl border-2 border-[#0F766E]/40 bg-white p-5 sm:p-7 space-y-5 shadow-xs"
                >
                  <div className="rounded-xl border border-teal-200 bg-teal-50/70 px-4 py-2.5 text-xs font-semibold text-[#0F766E] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Prescription Preview — Review all clinical fields and medicines before saving.
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreviewMode(false)}
                      className="rounded-lg border border-teal-300 bg-white px-3 py-1 text-xs font-bold text-[#0F766E] cursor-pointer"
                    >
                      Back to Edit
                    </button>
                  </div>

                  <header className="border-b-2 border-slate-900 pb-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-widest text-[#0F766E]">
                        Doctor Markaz • Peshawar Digital Prescription
                      </p>
                      <h3 className="text-xl font-black text-slate-900 mt-1">
                        {existingRx?.doctor_name_snapshot ||
                          medicalContext?.doctor_snapshot?.doctor_name ||
                          "Verified Doctor"}
                      </h3>
                      {(existingRx?.doctor_qualification_snapshot ||
                        medicalContext?.doctor_snapshot?.doctor_qualification) && (
                        <p className="text-xs font-semibold text-slate-700">
                          {existingRx?.doctor_qualification_snapshot ||
                            medicalContext?.doctor_snapshot?.doctor_qualification}
                        </p>
                      )}
                      {(existingRx?.doctor_pmdc_snapshot ||
                        medicalContext?.doctor_snapshot?.doctor_pmdc) && (
                        <p className="text-xs font-bold text-slate-800 mt-0.5">
                          PMDC Reg. No:{" "}
                          {existingRx?.doctor_pmdc_snapshot ||
                            medicalContext?.doctor_snapshot?.doctor_pmdc}
                        </p>
                      )}
                    </div>
                    <div className="sm:text-right text-xs text-slate-700 space-y-0.5">
                      {(existingRx?.clinic_name_snapshot ||
                        medicalContext?.doctor_snapshot?.clinic_name) && (
                        <p className="font-extrabold text-slate-900">
                          {existingRx?.clinic_name_snapshot ||
                            medicalContext?.doctor_snapshot?.clinic_name}
                        </p>
                      )}
                      {(existingRx?.clinic_address_snapshot ||
                        medicalContext?.doctor_snapshot?.clinic_address) && (
                        <p className="max-w-xs sm:ml-auto">
                          {existingRx?.clinic_address_snapshot ||
                            medicalContext?.doctor_snapshot?.clinic_address}
                        </p>
                      )}
                      <p className="font-semibold pt-1">
                        Appointment #{target.appointmentId} •{" "}
                        {existingRx ? "Draft Amendment" : "Draft Prescription"}
                      </p>
                    </div>
                  </header>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 py-2 border-b border-slate-200 text-xs">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-500 block">
                        Patient
                      </span>
                      <span className="font-extrabold text-slate-900">
                        {subject?.full_name || target.patientName}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-500 block">
                        Age / Gender
                      </span>
                      <span className="font-bold text-slate-800 capitalize">
                        {subject?.age_years !== null && subject?.age_years !== undefined
                          ? `${subject.age_years} yrs`
                          : "N/A"}{" "}
                        • {subject?.gender || "N/A"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-500 block">
                        Profile Scope
                      </span>
                      <span className="font-bold text-slate-800">
                        {subject ? formatRelationshipLabel(subject.relationship) : "Patient"}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2 text-xs sm:text-sm">
                    {chiefComplaint.trim() && (
                      <p>
                        <strong className="text-slate-900">Chief Complaint: </strong>
                        <span className="text-slate-800">{chiefComplaint.trim()}</span>
                      </p>
                    )}
                    {diagnosis.trim() && (
                      <p>
                        <strong className="text-slate-900">Diagnosis: </strong>
                        <span className="font-bold text-slate-900">{diagnosis.trim()}</span>
                      </p>
                    )}
                    {Object.entries(vitals).some(([, v]) => String(v || "").trim() !== "") && (
                      <div className="flex flex-wrap gap-1.5 pt-1 text-xs">
                        <strong className="text-slate-900 mr-1">Vitals:</strong>
                        {VITAL_FIELDS.filter((vf) => String(vitals[vf.key] || "").trim() !== "").map(
                          (vf) => (
                            <span
                              key={vf.key}
                              className="rounded-md border border-slate-300 px-2 py-0.5 font-semibold text-slate-800"
                            >
                              {vf.label}: {vitals[vf.key]}
                            </span>
                          )
                        )}
                      </div>
                    )}
                    {clinicalNotes.trim() && (
                      <p className="whitespace-pre-line text-slate-800">
                        <strong className="text-slate-900">Clinical Notes: </strong>
                        {clinicalNotes.trim()}
                      </p>
                    )}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-y-2 border-slate-900 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-700">
                          <th className="py-2 px-2">#</th>
                          <th className="py-2 px-2">Medicine &amp; Route</th>
                          <th className="py-2 px-2">Dosage</th>
                          <th className="py-2 px-2">Frequency</th>
                          <th className="py-2 px-2">Duration</th>
                          <th className="py-2 px-2">Instructions / Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {items.map((row, idx) => (
                          <tr key={`preview-med-${idx}`}>
                            <td className="py-2.5 px-2 font-bold align-top">{idx + 1}</td>
                            <td className="py-2.5 px-2 align-top">
                              <p className="font-bold text-slate-900">
                                {row.medicine_name.trim()}
                                {row.strength.trim() ? ` (${row.strength.trim()})` : ""}
                              </p>
                              {row.route.trim() && (
                                <p className="text-[11px] text-slate-500 capitalize">
                                  Route: {row.route.trim()}
                                </p>
                              )}
                            </td>
                            <td className="py-2.5 px-2 font-semibold align-top">
                              {row.dosage.trim()}
                            </td>
                            <td className="py-2.5 px-2 font-semibold align-top">
                              {row.frequency.trim()}
                            </td>
                            <td className="py-2.5 px-2 font-semibold align-top">
                              {row.duration.trim()}
                            </td>
                            <td className="py-2.5 px-2 text-slate-700 align-top">
                              {[row.timing_instruction.trim(), row.notes.trim()]
                                .filter(Boolean)
                                .join(" — ") || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {prescribedTests.length > 0 && (
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 text-xs space-y-1.5">
                      <strong className="text-indigo-950 block">
                        Prescribed Laboratory Tests ({prescribedTests.length}):
                      </strong>
                      <ul className="list-disc pl-4 space-y-1 text-slate-800">
                        {prescribedTests.map((t, tIdx) => (
                          <li key={`preview-test-${tIdx}`}>
                            <span className="font-bold">{t.test_name.trim()}</span>
                            {t.sample_type.trim() ? ` (${t.sample_type.trim()})` : ""}
                            {t.notes.trim() ? ` — ${t.notes.trim()}` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {generalInstructions.trim() && (
                    <div className="text-xs sm:text-sm">
                      <strong className="text-slate-900 block mb-0.5">
                        General Patient Instructions:
                      </strong>
                      <p className="text-slate-800 whitespace-pre-line">
                        {generalInstructions.trim()}
                      </p>
                    </div>
                  )}

                  <p className="text-xs font-semibold text-slate-700 pt-2 border-t border-dashed border-slate-300">
                    <strong>Follow-up Recommendation: </strong>
                    {followUpDate ? `${formatDate(followUpDate)} (PKT)` : "As needed"}
                  </p>

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800"
                    >
                      {formError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setPreviewMode(false)}
                      className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 cursor-pointer min-h-[44px]"
                    >
                      Back to Edit
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={(e) => {
                        if (existingRx && !confirmingAmendment) {
                          setConfirmingAmendment(true);
                          setPreviewMode(false);
                          return;
                        }
                        void handleSavePrescription(e as unknown as FormEvent);
                      }}
                      className="rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm cursor-pointer disabled:opacity-50 min-h-[44px]"
                    >
                      {submitting
                        ? "Saving..."
                        : existingRx
                          ? confirmingAmendment
                            ? "Confirm & Save New Version"
                            : "Proceed to Amendment Confirmation"
                          : "Confirm & Issue Prescription"}
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleSavePrescription}
                  className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 space-y-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                      <h3 className="text-base font-extrabold text-slate-900">
                        {existingRx ? "Amend Prescription" : "Issue New Prescription"}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {existingRx
                          ? "Editing creates a new immutable prescription version. Previous versions remain preserved."
                          : "Enter clinical findings and medicines manually for this consultation."}
                      </p>
                    </div>
                    {existingRx && (
                      <span
                        className={`rounded-full border px-3 py-1 text-xs font-bold uppercase ${
                          existingRx.status === "voided"
                            ? "bg-rose-50 border-rose-200 text-rose-800"
                            : existingRx.status === "amended"
                              ? "bg-amber-50 border-amber-200 text-amber-800"
                              : "bg-emerald-50 border-emerald-200 text-emerald-800"
                        }`}
                      >
                        Status: {existingRx.status}
                      </span>
                    )}
                  </div>

                  {!existingRx && !formSuccess && (
                    <div
                      role="status"
                      className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-600"
                    >
                      No prescription has been created for this appointment yet.
                    </div>
                  )}

                  {isVoided && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-semibold text-rose-800">
                      This prescription has been voided and is locked against further amendments. You may still view historical versions in Version History.
                    </div>
                  )}

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800"
                    >
                      {formError}
                    </div>
                  )}

                  {formSuccess && (
                    <div
                      role="status"
                      className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>{formSuccess}</span>
                      {existingRx && (
                        <Link
                          href={`/prescriptions/${existingRx.id}`}
                          className="font-bold text-[#0F766E] underline"
                        >
                          Open Printable Page →
                        </Link>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="rx-cc" className="block text-xs font-bold text-slate-700 mb-1">
                        Chief Complaint
                      </label>
                      <input
                        id="rx-cc"
                        type="text"
                        disabled={isVoided}
                        maxLength={500}
                        value={chiefComplaint}
                        onChange={(e) => {
                          setChiefComplaint(e.target.value);
                          setConfirmingAmendment(false);
                        }}
                        placeholder="e.g., Persistent dry cough for 3 days"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="rx-diag" className="block text-xs font-bold text-slate-700 mb-1">
                        Diagnosis
                      </label>
                      <input
                        id="rx-diag"
                        type="text"
                        disabled={isVoided}
                        maxLength={1000}
                        value={diagnosis}
                        onChange={(e) => {
                          setDiagnosis(e.target.value);
                          setConfirmingAmendment(false);
                        }}
                        placeholder="e.g., Acute Upper Respiratory Infection"
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                  </div>

                  {/* Vitals */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                    <p className="text-xs font-bold text-slate-700">Recorded Vitals (Optional)</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {VITAL_FIELDS.map((vf) => (
                        <div key={vf.key}>
                          <label
                            htmlFor={`vital-${vf.key}`}
                            className="block text-[11px] font-semibold text-slate-600 mb-1"
                          >
                            {vf.label}
                          </label>
                          <input
                            id={`vital-${vf.key}`}
                            type="number"
                            step="any"
                            disabled={isVoided}
                            value={vitals[vf.key] || ""}
                            onChange={(e) => {
                              setVitals((prev) => ({ ...prev, [vf.key]: e.target.value }));
                              setConfirmingAmendment(false);
                            }}
                            placeholder={vf.placeholder}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Medicine Items */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                        Medicines * ({items.length})
                      </p>
                      {!isVoided && (
                        <button
                          type="button"
                          onClick={addMedicineRow}
                          disabled={items.length >= 30}
                          className="rounded-xl border border-teal-200 bg-teal-50 hover:bg-teal-100 px-3.5 py-1.5 text-xs font-bold text-[#0F766E] cursor-pointer disabled:opacity-50"
                        >
                          + Add Medicine
                        </button>
                      )}
                    </div>

                    <div className="space-y-3">
                      {items.map((row, idx) => (
                        <div
                          key={idx}
                          className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-extrabold text-slate-700">
                              Medicine #{idx + 1}
                            </span>
                            {!isVoided && items.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removeMedicineRow(idx)}
                                className="text-xs font-bold text-rose-600 hover:underline cursor-pointer"
                              >
                                Remove
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                            <div>
                              <label
                                htmlFor={`med-name-${idx}`}
                                className="block text-[11px] font-bold text-slate-600 mb-1"
                              >
                                Medicine Name *
                              </label>
                              <input
                                id={`med-name-${idx}`}
                                type="text"
                                required
                                disabled={isVoided}
                                maxLength={160}
                                value={row.medicine_name}
                                onChange={(e) =>
                                  updateMedicineField(idx, "medicine_name", e.target.value)
                                }
                                placeholder="e.g., Tab Panadol"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`med-dosage-${idx}`}
                                className="block text-[11px] font-bold text-slate-600 mb-1"
                              >
                                Dosage *
                              </label>
                              <input
                                id={`med-dosage-${idx}`}
                                type="text"
                                required
                                disabled={isVoided}
                                maxLength={80}
                                value={row.dosage}
                                onChange={(e) =>
                                  updateMedicineField(idx, "dosage", e.target.value)
                                }
                                placeholder="e.g., 500 mg"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`med-freq-${idx}`}
                                className="block text-[11px] font-bold text-slate-600 mb-1"
                              >
                                Frequency *
                              </label>
                              <input
                                id={`med-freq-${idx}`}
                                type="text"
                                required
                                disabled={isVoided}
                                maxLength={80}
                                value={row.frequency}
                                onChange={(e) =>
                                  updateMedicineField(idx, "frequency", e.target.value)
                                }
                                placeholder="e.g., Twice daily (BD)"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`med-dur-${idx}`}
                                className="block text-[11px] font-bold text-slate-600 mb-1"
                              >
                                Duration *
                              </label>
                              <input
                                id={`med-dur-${idx}`}
                                type="text"
                                required
                                disabled={isVoided}
                                maxLength={80}
                                value={row.duration}
                                onChange={(e) =>
                                  updateMedicineField(idx, "duration", e.target.value)
                                }
                                placeholder="e.g., 5 days"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                            <div>
                              <label
                                htmlFor={`med-strength-${idx}`}
                                className="block text-[11px] font-semibold text-slate-600 mb-1"
                              >
                                Strength (Optional)
                              </label>
                              <input
                                id={`med-strength-${idx}`}
                                type="text"
                                disabled={isVoided}
                                maxLength={80}
                                value={row.strength}
                                onChange={(e) => updateMedicineField(idx, "strength", e.target.value)}
                                placeholder="e.g., 500mg"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`med-route-${idx}`}
                                className="block text-[11px] font-semibold text-slate-600 mb-1"
                              >
                                Route (Optional)
                              </label>
                              <input
                                id={`med-route-${idx}`}
                                type="text"
                                disabled={isVoided}
                                maxLength={40}
                                value={row.route}
                                onChange={(e) => updateMedicineField(idx, "route", e.target.value)}
                                placeholder="e.g., Oral"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`med-timing-${idx}`}
                                className="block text-[11px] font-semibold text-slate-600 mb-1"
                              >
                                Timing Instruction (Optional)
                              </label>
                              <input
                                id={`med-timing-${idx}`}
                                type="text"
                                disabled={isVoided}
                                maxLength={120}
                                value={row.timing_instruction}
                                onChange={(e) =>
                                  updateMedicineField(idx, "timing_instruction", e.target.value)
                                }
                                placeholder="e.g., After meals"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`med-notes-${idx}`}
                                className="block text-[11px] font-semibold text-slate-600 mb-1"
                              >
                                Medicine Notes (Optional)
                              </label>
                              <input
                                id={`med-notes-${idx}`}
                                type="text"
                                disabled={isVoided}
                                maxLength={300}
                                value={row.notes}
                                onChange={(e) => updateMedicineField(idx, "notes", e.target.value)}
                                placeholder="Any special note"
                                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Prescribed Laboratory Tests */}
                  <div className="space-y-3 rounded-2xl border border-indigo-200/80 bg-indigo-50/35 p-3.5 sm:p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-extrabold uppercase tracking-wider text-indigo-950">
                          Prescribed Laboratory Tests ({prescribedTests.length})
                        </p>
                        <p className="text-[11px] text-slate-600">
                          Displayed separately from medicines in patient prescriptions &amp; laboratory booking shortcuts.
                        </p>
                      </div>
                      {!isVoided && (
                        <button
                          type="button"
                          onClick={addPrescribedTestRow}
                          disabled={prescribedTests.length >= 20}
                          className="rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-800 cursor-pointer disabled:opacity-50"
                        >
                          + Add Lab Test
                        </button>
                      )}
                    </div>

                    {prescribedTests.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No laboratory tests added yet. Click &ldquo;+ Add Lab Test&rdquo; if diagnostics are required.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {prescribedTests.map((tRow, tIdx) => (
                          <div
                            key={`lab-test-row-${tIdx}`}
                            className="rounded-xl border border-indigo-200/80 bg-white p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold text-indigo-900">
                                Lab Test #{tIdx + 1}
                              </span>
                              {!isVoided && (
                                <button
                                  type="button"
                                  onClick={() => removePrescribedTestRow(tIdx)}
                                  className="text-xs font-bold text-rose-600 hover:underline cursor-pointer"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label
                                  htmlFor={`rx-lab-name-${tIdx}`}
                                  className="block text-[11px] font-bold text-slate-600 mb-1"
                                >
                                  Test Name *
                                </label>
                                <input
                                  id={`rx-lab-name-${tIdx}`}
                                  type="text"
                                  required
                                  disabled={isVoided}
                                  maxLength={160}
                                  value={tRow.test_name}
                                  onChange={(e) =>
                                    updatePrescribedTestField(tIdx, "test_name", e.target.value)
                                  }
                                  placeholder="e.g., Complete Blood Count (CBC)"
                                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                                />
                              </div>
                              <div>
                                <label
                                  htmlFor={`rx-lab-sample-${tIdx}`}
                                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                                >
                                  Sample Type (Optional)
                                </label>
                                <input
                                  id={`rx-lab-sample-${tIdx}`}
                                  type="text"
                                  disabled={isVoided}
                                  maxLength={60}
                                  value={tRow.sample_type}
                                  onChange={(e) =>
                                    updatePrescribedTestField(tIdx, "sample_type", e.target.value)
                                  }
                                  placeholder="e.g., Blood / Urine"
                                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                                />
                              </div>
                              <div>
                                <label
                                  htmlFor={`rx-lab-notes-${tIdx}`}
                                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                                >
                                  Preparation / Notes (Optional)
                                </label>
                                <input
                                  id={`rx-lab-notes-${tIdx}`}
                                  type="text"
                                  disabled={isVoided}
                                  maxLength={300}
                                  value={tRow.notes}
                                  onChange={(e) =>
                                    updatePrescribedTestField(tIdx, "notes", e.target.value)
                                  }
                                  placeholder="e.g., 10-hour fasting required"
                                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                                />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Instructions, Clinical Notes & Follow-up */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="rx-notes" className="block text-xs font-bold text-slate-700 mb-1">
                        Clinical Notes (Optional)
                      </label>
                      <textarea
                        id="rx-notes"
                        rows={2}
                        disabled={isVoided}
                        maxLength={4000}
                        value={clinicalNotes}
                        onChange={(e) => {
                          setClinicalNotes(e.target.value);
                          setConfirmingAmendment(false);
                        }}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="rx-instr" className="block text-xs font-bold text-slate-700 mb-1">
                        General Patient Instructions (Optional)
                      </label>
                      <textarea
                        id="rx-instr"
                        rows={2}
                        disabled={isVoided}
                        maxLength={2000}
                        value={generalInstructions}
                        onChange={(e) => {
                          setGeneralInstructions(e.target.value);
                          setConfirmingAmendment(false);
                        }}
                        placeholder="Hydration, rest, dietary advice..."
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="rx-followup" className="block text-xs font-bold text-slate-700 mb-1">
                        Follow-up Date (Optional PKT)
                      </label>
                      <input
                        id="rx-followup"
                        type="date"
                        disabled={isVoided}
                        min={todayPkt}
                        value={followUpDate}
                        onChange={(e) => {
                          setFollowUpDate(e.target.value);
                          setConfirmingAmendment(false);
                        }}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none disabled:bg-slate-100"
                      />
                    </div>

                    {existingRx && !isVoided && (
                      <div>
                        <label
                          htmlFor="rx-amend-reason"
                          className="block text-xs font-bold text-slate-700 mb-1"
                        >
                          Amendment Reason (Optional — creates new version)
                        </label>
                        <input
                          id="rx-amend-reason"
                          type="text"
                          maxLength={500}
                          value={amendmentReason}
                          onChange={(e) => {
                            setAmendmentReason(e.target.value);
                            setConfirmingAmendment(false);
                          }}
                          placeholder="e.g., Adjusted dosage after lab results"
                          className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                        />
                      </div>
                    )}
                  </div>

                  {existingRx && confirmingAmendment && !isVoided && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2">
                      <p className="font-bold">
                        Confirm Amendment Submission
                      </p>
                      <p>
                        Submitting will save a new immutable version while preserving previous versions for audit and patient safety. Click &ldquo;Confirm &amp; Save New Version&rdquo; to proceed.
                      </p>
                    </div>
                  )}

                  {existingRx && isVoidModalOpen && !isVoided && (
                    <div
                      role="region"
                      aria-label="Confirm Prescription Void"
                      className="rounded-2xl border-2 border-rose-300 bg-rose-50/90 p-4 text-xs text-rose-950 space-y-3"
                    >
                      <div>
                        <p className="text-sm font-extrabold text-rose-900">
                          Confirm Void Prescription
                        </p>
                        <p className="mt-1 text-rose-800 leading-relaxed">
                          Warning: This issued prescription will be marked <strong>Voided</strong> permanently. All previous versions remain preserved in immutable history, and no future amendments will be allowed.
                        </p>
                      </div>

                      {voidError && (
                        <div
                          role="alert"
                          className="rounded-xl border border-rose-300 bg-white px-3 py-2 text-xs font-semibold text-rose-800"
                        >
                          {voidError}
                        </div>
                      )}

                      <div>
                        <label
                          htmlFor="rx-void-reason"
                          className="block text-xs font-bold text-rose-900 mb-1"
                        >
                          Void Reason * (3–500 characters)
                        </label>
                        <textarea
                          id="rx-void-reason"
                          rows={2}
                          maxLength={500}
                          disabled={voiding}
                          value={voidReason}
                          onChange={(e) => {
                            setVoidReason(e.target.value);
                            if (voidError) setVoidError("");
                          }}
                          placeholder="e.g., Issued under incorrect dose or replaced following new allergy report"
                          className="w-full rounded-xl border border-rose-300 bg-white px-3.5 py-2 text-xs text-slate-900 focus:border-rose-600 focus:outline-none disabled:bg-slate-100"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={voiding}
                          onClick={() => {
                            setIsVoidModalOpen(false);
                            setVoidError("");
                          }}
                          className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 cursor-pointer min-h-[40px]"
                        >
                          Cancel Void
                        </button>
                        <button
                          type="button"
                          disabled={voiding}
                          onClick={() => void handleConfirmVoid()}
                          className="rounded-xl bg-rose-700 hover:bg-rose-800 px-4 py-2 text-xs font-bold text-white shadow-xs cursor-pointer disabled:opacity-50 min-h-[40px]"
                        >
                          {voiding ? "Voiding..." : "Confirm Void Prescription"}
                        </button>
                      </div>
                    </div>
                  )}

                  {!isVoided && (
                    <div className="pt-2 flex flex-wrap items-center justify-end gap-2.5">
                      <div className="text-[11px] text-slate-500 mr-auto">
                        {medicalContext?.appointment.status
                          ? `Appointment status: ${medicalContext.appointment.status} • ${formatDate(medicalContext.appointment.appointment_date)} at ${formatTime(medicalContext.appointment.appointment_time)}`
                          : null}
                      </div>
                      {existingRx && !isVoidModalOpen && (
                        <button
                          type="button"
                          disabled={submitting || voiding}
                          onClick={() => {
                            setConfirmingAmendment(false);
                            setVoidError("");
                            setIsVoidModalOpen(true);
                          }}
                          className="rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 px-4 py-2.5 text-xs font-bold text-rose-800 cursor-pointer disabled:opacity-50 min-h-[44px]"
                        >
                          Void Prescription
                        </button>
                      )}
                      {!isVoidModalOpen && (
                        <button
                          type="button"
                          disabled={submitting || voiding}
                          onClick={handleOpenDraftPreview}
                          className="rounded-xl border border-teal-300 bg-teal-50 hover:bg-teal-100 px-4 py-2.5 text-xs font-bold text-[#0F766E] cursor-pointer disabled:opacity-50 min-h-[44px]"
                        >
                          Preview Prescription
                        </button>
                      )}
                      {confirmingAmendment && (
                        <button
                          type="button"
                          onClick={() => setConfirmingAmendment(false)}
                          disabled={submitting || voiding}
                          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 cursor-pointer min-h-[44px]"
                        >
                          Back to Editing
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={submitting || voiding || isVoidModalOpen}
                        className="rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm cursor-pointer disabled:opacity-50 min-h-[44px]"
                      >
                        {submitting
                          ? "Saving..."
                          : existingRx
                            ? confirmingAmendment
                              ? "Confirm & Save New Version"
                              : "Review Amendment"
                            : "Issue Prescription"}
                      </button>
                    </div>
                  )}
                </form>
              )}
            </div>
          )}

          {/* TAB C: READ-ONLY VERSION HISTORY */}
          {activeTab === "versions" && existingRx && (
            <PrescriptionVersionHistoryPanel
              prescriptionId={existingRx.id}
              versions={versions}
              loading={versionsLoading}
              error={versionsError}
              onRetry={() => void loadVersionsForRx(existingRx.id)}
            />
          )}
        </div>
      </div>

      <PrivateDocumentPreviewModal
        preview={previewState}
        onClose={() => {
          revokePreviewUrl();
          setPreviewState(null);
        }}
      />
    </div>
  );
}
