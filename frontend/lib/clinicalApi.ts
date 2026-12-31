import { API_URL } from "./api";

export const MAX_CLINICAL_FILE_BYTES = 4 * 1024 * 1024;

export const ALLOWED_MEDICAL_RECORD_TYPES = [
  { value: "lab_report", label: "Lab Report" },
  { value: "imaging", label: "Imaging / X-Ray / Ultrasound" },
  { value: "prescription_scan", label: "External Prescription Scan" },
  { value: "discharge_summary", label: "Hospital Discharge Summary" },
  { value: "vaccination", label: "Vaccination Record" },
  { value: "vital_summary", label: "Vitals / Monitoring Log" },
  { value: "other", label: "Other Medical Document" },
] as const;

export type MedicalRecordType = (typeof ALLOWED_MEDICAL_RECORD_TYPES)[number]["value"];

export const FAMILY_RELATIONSHIPS = [
  { value: "child", label: "Child" },
  { value: "parent", label: "Parent" },
  { value: "spouse", label: "Spouse" },
  { value: "sibling", label: "Sibling" },
  { value: "grandparent", label: "Grandparent" },
  { value: "guardian", label: "Guardian Dependent" },
  { value: "other", label: "Other Family Member" },
] as const;

export type FamilyRelationship = (typeof FAMILY_RELATIONSHIPS)[number]["value"];

export const FAMILY_GENDERS = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "other", label: "Other" },
] as const;

export type FamilyGender = (typeof FAMILY_GENDERS)[number]["value"];

export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;

export const ALLOWED_CLINICAL_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const ALLOWED_CLINICAL_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png", ".webp"];

export type FamilyMember = {
  id: number;
  patient_id: number;
  full_name: string;
  relationship: FamilyRelationship | string;
  date_of_birth: string | null;
  gender: FamilyGender | string | null;
  blood_group: string | null;
  phone: string | null;
  allergies_summary: string | null;
  chronic_conditions_summary: string | null;
  can_view_records: boolean;
  can_book_appointments: boolean;
  consent_confirmed: boolean;
  consent_confirmed_at: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type MedicalRecord = {
  id: number;
  patient_id: number;
  family_member_id: number | null;
  appointment_id: number | null;
  uploaded_by_user_id: number;
  record_type: MedicalRecordType | string;
  title: string;
  record_date: string | null;
  facility_name: string | null;
  notes: string | null;
  mime_type: string | null;
  original_filename: string | null;
  file_size_bytes: number | null;
  has_file: boolean;
  share_with_doctors: boolean;
  created_at: string;
  updated_at: string;
  family_member_name?: string | null;
  family_member_relationship?: string | null;
};

export type PrescriptionItem = {
  id?: number;
  sort_order?: number;
  medicine_name: string;
  strength?: string | null;
  dosage: string;
  frequency: string;
  duration: string;
  route?: string | null;
  timing_instruction?: string | null;
  notes?: string | null;
};

export type PrescribedLabTestItem =
  | string
  | {
      test_name: string;
      sample_type?: string | null;
      notes?: string | null;
    };

export type PrescriptionVitals = Record<string, string | number>;

export type Prescription = {
  id: number;
  appointment_id: number;
  doctor_id: number;
  patient_id: number;
  family_member_id: number | null;
  doctor_name_snapshot: string;
  doctor_pmdc_snapshot: string | null;
  doctor_qualification_snapshot: string | null;
  clinic_name_snapshot: string | null;
  clinic_address_snapshot: string | null;
  patient_name_snapshot: string;
  patient_age_years: number | null;
  patient_gender: string | null;
  chief_complaint: string | null;
  diagnosis: string | null;
  vitals_json: PrescriptionVitals;
  clinical_notes: string | null;
  general_instructions: string | null;
  follow_up_date: string | null;
  status: "draft" | "issued" | "amended" | "voided" | string;
  issued_at: string | null;
  created_at: string;
  updated_at: string;
  appointment_date?: string | null;
  appointment_time?: string | null;
  family_member_name?: string | null;
  family_member_relationship?: string | null;
  version_number?: number;
  items: PrescriptionItem[];
  prescribed_tests?: PrescribedLabTestItem[];
};

export type PrescriptionVersion = {
  id: number;
  prescription_id: number;
  version_number: number;
  change_type: "issued" | "amended" | "voided" | string;
  status: "draft" | "issued" | "amended" | "voided" | string;
  doctor_id: number;
  doctor_snapshot: {
    doctor_name: string;
    doctor_pmdc: string | null;
    doctor_qualification: string | null;
    clinic_name: string | null;
    clinic_address: string | null;
  };
  patient_snapshot: {
    patient_name: string;
    patient_age_years: number | null;
    patient_gender: string | null;
  };
  chief_complaint: string | null;
  diagnosis: string | null;
  vitals_json: PrescriptionVitals;
  clinical_notes: string | null;
  general_instructions: string | null;
  follow_up_date: string | null;
  items: PrescriptionItem[];
  prescribed_tests?: PrescribedLabTestItem[];
  amendment_reason: string | null;
  created_at: string;
};

export type PrescriptionVersionsResponse = {
  prescription_id: number;
  appointment_id: number;
  current_status: string;
  total_versions: number;
  versions: PrescriptionVersion[];
};

export type SubjectPatientSummary = {
  scope: "self" | "family_member";
  patient_id: number;
  family_member_id: number | null;
  full_name: string;
  relationship: string;
  age_years: number | null;
  gender: string | null;
  blood_group?: string | null;
  allergies_summary?: string | null;
  chronic_conditions_summary?: string | null;
  can_view_records: boolean;
};

export type DoctorAppointmentMedicalContext = {
  appointment: {
    id: number;
    appointment_date: string;
    appointment_time: string;
    status: string;
    consultation_mode: string;
    reason: string | null;
    token_number: string | null;
    family_member_id: number | null;
  };
  doctor_snapshot?: {
    doctor_name: string | null;
    doctor_pmdc: string | null;
    doctor_qualification: string | null;
    clinic_name: string | null;
    clinic_address: string | null;
  };
  subject_patient: SubjectPatientSummary;
  records_access_restricted: boolean;
  records: MedicalRecord[];
  records_total: number;
  prior_prescriptions: Prescription[];
  current_prescription: Prescription | null;
};

export type ApiCallResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; unauthorized: boolean; aborted?: boolean; message: string };

export function formatRecordTypeLabel(type: string | null | undefined): string {
  const match = ALLOWED_MEDICAL_RECORD_TYPES.find((item) => item.value === type);
  return match ? match.label : String(type || "Other Document");
}

export function formatRelationshipLabel(rel: string | null | undefined): string {
  if (!rel || rel === "self") return "Myself";
  const match = FAMILY_RELATIONSHIPS.find((item) => item.value === rel);
  return match ? match.label : rel.charAt(0).toUpperCase() + rel.slice(1);
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatPktDateTime(timestamp: string | null | undefined): string {
  if (!timestamp) return "N/A";
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return String(timestamp);
  try {
    return (
      new Intl.DateTimeFormat("en-PK", {
        timeZone: "Asia/Karachi",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(parsed) + " PKT"
    );
  } catch {
    return String(timestamp);
  }
}

export function computeDisplayAge(dobStr: string | null | undefined): number | null {
  if (!dobStr) return null;
  const clean = dobStr.split("T")[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return null;
  const todayStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const tm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayStr);
  if (!tm) return null;
  let age = Number(tm[1]) - Number(m[1]);
  if (
    Number(tm[2]) < Number(m[2]) ||
    (Number(tm[2]) === Number(m[2]) && Number(tm[3]) < Number(m[3]))
  ) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

export function validateMedicalUploadFile(file: File): { ok: true } | { ok: false; message: string } {
  if (file.size <= 0) {
    return { ok: false, message: "Selected file is empty." };
  }
  if (file.size > MAX_CLINICAL_FILE_BYTES) {
    return { ok: false, message: "File exceeds the 4 MB maximum upload limit." };
  }
  const dotIdx = file.name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
  if (!ALLOWED_CLINICAL_EXTENSIONS.includes(ext)) {
    return { ok: false, message: "Only PDF, JPG, JPEG, PNG, and WEBP files are allowed." };
  }
  if (file.type && !ALLOWED_CLINICAL_MIME_TYPES.has(file.type.toLowerCase())) {
    return { ok: false, message: "Unsupported file type. Upload a PDF, JPG, PNG, or WEBP file." };
  }
  return { ok: true };
}

function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("doctorMarkazToken");
}

async function clinicalRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    formData?: FormData;
    signal?: AbortSignal;
  } = {}
): Promise<ApiCallResult<T>> {
  const token = getAuthToken();
  if (!token) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: "Please sign in to continue.",
    };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  let bodyPayload: BodyInit | undefined;
  if (options.formData) {
    bodyPayload = options.formData;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    bodyPayload = JSON.stringify(options.body);
  }

  try {
    const res = await fetch(`${API_URL}${path}`, {
      method: options.method || "GET",
      headers,
      body: bodyPayload,
      signal: options.signal,
    });

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        unauthorized: true,
        message: "Your session has expired. Please sign in again.",
      };
    }

    const payload = await res.json().catch(() => null);
    if (!res.ok || (payload && payload.success === false)) {
      return {
        ok: false,
        status: res.status,
        unauthorized: false,
        message: payload?.message || `Request failed (${res.status}).`,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: payload as T,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, status: 0, unauthorized: false, aborted: true, message: "Request cancelled." };
    }
    return {
      ok: false,
      status: 0,
      unauthorized: false,
      message: "Unable to connect to the server. Please try again.",
    };
  }
}

export async function fetchAuthenticatedPrivateFileBlob(
  path: string
): Promise<
  | { ok: true; blob: Blob; contentType: string; filename: string }
  | { ok: false; status: number; unauthorized: boolean; message: string }
> {
  const token = getAuthToken();
  if (!token) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: "Please sign in to view private documents.",
    };
  }

  try {
    const res = await fetch(`${API_URL}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        unauthorized: true,
        message: "Session expired. Please sign in again.",
      };
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      return {
        ok: false,
        status: res.status,
        unauthorized: false,
        message: errJson?.message || "Unable to open private medical file.",
      };
    }

    const blob = await res.blob();
    const contentType = res.headers.get("content-type") || blob.type || "application/octet-stream";
    const disp = res.headers.get("content-disposition") || "";
    const match = /filename="?([^";]+)"?/i.exec(disp);
    const filename = match?.[1] || "medical-record";

    return { ok: true, blob, contentType, filename };
  } catch {
    return {
      ok: false,
      status: 0,
      unauthorized: false,
      message: "Unable to download private file.",
    };
  }
}

// ==========================================
// Patient Family Members API
// ==========================================

export function listPatientFamilyMembers(options: { includeInactive?: boolean; signal?: AbortSignal } = {}) {
  const qs = options.includeInactive ? "?include_inactive=true" : "";
  return clinicalRequest<{ members: FamilyMember[]; total: number }>(`/api/patient/family-members${qs}`, {
    signal: options.signal,
  });
}

export function createPatientFamilyMember(payload: {
  full_name: string;
  relationship: string;
  date_of_birth?: string | null;
  gender?: string | null;
  blood_group?: string | null;
  phone?: string | null;
  allergies_summary?: string | null;
  chronic_conditions_summary?: string | null;
  can_view_records: boolean;
  can_book_appointments: boolean;
  consent_confirmed: boolean;
}) {
  return clinicalRequest<{ message: string; member: FamilyMember }>("/api/patient/family-members", {
    method: "POST",
    body: payload,
  });
}

export function updatePatientFamilyMember(
  memberId: number,
  payload: {
    full_name?: string;
    relationship?: string;
    date_of_birth?: string | null;
    gender?: string | null;
    blood_group?: string | null;
    phone?: string | null;
    allergies_summary?: string | null;
    chronic_conditions_summary?: string | null;
    can_view_records?: boolean;
    can_book_appointments?: boolean;
  }
) {
  return clinicalRequest<{ message: string; member: FamilyMember }>(
    `/api/patient/family-members/${memberId}`,
    { method: "PUT", body: payload }
  );
}

export function deactivatePatientFamilyMember(memberId: number) {
  return clinicalRequest<{ message: string; member: FamilyMember }>(
    `/api/patient/family-members/${memberId}`,
    { method: "DELETE" }
  );
}

// ==========================================
// Patient Medical Records API
// ==========================================

export function listPatientMedicalRecords(
  filters: {
    familyMemberScope?: "all" | "self" | "member";
    familyMemberId?: number | null;
    recordType?: string;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {}
) {
  const params = new URLSearchParams();
  if (filters.familyMemberScope) params.set("family_member_scope", filters.familyMemberScope);
  if (filters.familyMemberId) params.set("family_member_id", String(filters.familyMemberId));
  if (filters.recordType) params.set("record_type", filters.recordType);
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.offset !== undefined) params.set("offset", String(filters.offset));
  const qs = params.toString();
  return clinicalRequest<{ records: MedicalRecord[]; total: number }>(
    `/api/patient/medical-records${qs ? `?${qs}` : ""}`,
    { signal: filters.signal }
  );
}

export function createPatientMedicalRecord(input: {
  title: string;
  record_type: string;
  family_member_id?: number | null;
  record_date?: string | null;
  facility_name?: string | null;
  notes?: string | null;
  share_with_doctors: boolean;
  file?: File | null;
}) {
  if (input.file) {
    const fd = new FormData();
    fd.append("title", input.title);
    fd.append("record_type", input.record_type);
    if (input.family_member_id) fd.append("family_member_id", String(input.family_member_id));
    if (input.record_date) fd.append("record_date", input.record_date);
    if (input.facility_name) fd.append("facility_name", input.facility_name);
    if (input.notes) fd.append("notes", input.notes);
    fd.append("share_with_doctors", String(input.share_with_doctors));
    fd.append("file", input.file);
    return clinicalRequest<{ message: string; record: MedicalRecord }>("/api/patient/medical-records", {
      method: "POST",
      formData: fd,
    });
  }

  return clinicalRequest<{ message: string; record: MedicalRecord }>("/api/patient/medical-records", {
    method: "POST",
    body: {
      title: input.title,
      record_type: input.record_type,
      family_member_id: input.family_member_id || null,
      record_date: input.record_date || null,
      facility_name: input.facility_name || null,
      notes: input.notes || null,
      share_with_doctors: input.share_with_doctors,
    },
  });
}

export function getPatientMedicalRecord(recordId: number, signal?: AbortSignal) {
  return clinicalRequest<{ record: MedicalRecord }>(`/api/patient/medical-records/${recordId}`, {
    signal,
  });
}

export function updatePatientMedicalRecord(
  recordId: number,
  payload: {
    title?: string;
    record_type?: string;
    record_date?: string | null;
    facility_name?: string | null;
    notes?: string | null;
    share_with_doctors?: boolean;
  }
) {
  return clinicalRequest<{ message: string; record: MedicalRecord }>(
    `/api/patient/medical-records/${recordId}`,
    { method: "PATCH", body: payload }
  );
}

export function deletePatientMedicalRecord(recordId: number) {
  return clinicalRequest<{ message: string }>(`/api/patient/medical-records/${recordId}`, {
    method: "DELETE",
  });
}

// ==========================================
// Patient Prescriptions API
// ==========================================

export function listPatientPrescriptions(
  filters: {
    familyMemberScope?: "all" | "self" | "member";
    familyMemberId?: number | null;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {}
) {
  const params = new URLSearchParams();
  if (filters.familyMemberScope) params.set("family_member_scope", filters.familyMemberScope);
  if (filters.familyMemberId) params.set("family_member_id", String(filters.familyMemberId));
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.offset !== undefined) params.set("offset", String(filters.offset));
  const qs = params.toString();
  return clinicalRequest<{ prescriptions: Prescription[]; total: number }>(
    `/api/patient/prescriptions${qs ? `?${qs}` : ""}`,
    { signal: filters.signal }
  );
}

export function getPatientPrescription(prescriptionId: number, signal?: AbortSignal) {
  return clinicalRequest<{ prescription: Prescription }>(`/api/patient/prescriptions/${prescriptionId}`, {
    signal,
  });
}

export function getPatientPrescriptionVersions(prescriptionId: number, signal?: AbortSignal) {
  return clinicalRequest<PrescriptionVersionsResponse>(
    `/api/patient/prescriptions/${prescriptionId}/versions`,
    { signal }
  );
}

// ==========================================
// Doctor Clinical Context & Prescriptions API
// ==========================================

export function getDoctorAppointmentMedicalContext(appointmentId: number, signal?: AbortSignal) {
  return clinicalRequest<DoctorAppointmentMedicalContext>(
    `/api/doctor/appointments/${appointmentId}/medical-context`,
    { signal }
  );
}

export type ResolvedDoctorPrescriptionState =
  | { kind: "unauthorized"; message: string; existingRx: null; errorMessage: "" }
  | { kind: "error"; message: string; existingRx: null; errorMessage: string }
  | { kind: "empty"; existingRx: null; errorMessage: "" }
  | { kind: "loaded"; existingRx: Prescription; errorMessage: "" };

/**
 * Derive current appointment prescription state from medical-context (200 OK with
 * `current_prescription: null` when absent) to avoid misleading 404 console noise
 * while still surfacing genuine 401/403/404/500/network errors.
 */
export function resolveDoctorPrescriptionFromContextResult(
  ctxRes: ApiCallResult<DoctorAppointmentMedicalContext>
): ResolvedDoctorPrescriptionState {
  if (!ctxRes.ok) {
    if (ctxRes.unauthorized) {
      return {
        kind: "unauthorized",
        message: ctxRes.message,
        existingRx: null,
        errorMessage: "",
      };
    }
    return {
      kind: "error",
      message: ctxRes.message,
      existingRx: null,
      errorMessage: ctxRes.message,
    };
  }

  const rx = ctxRes.data.current_prescription ?? null;
  if (!rx) {
    return {
      kind: "empty",
      existingRx: null,
      errorMessage: "",
    };
  }

  return {
    kind: "loaded",
    existingRx: rx,
    errorMessage: "",
  };
}

export function getDoctorAppointmentPrescription(appointmentId: number, signal?: AbortSignal) {
  return clinicalRequest<{ prescription: Prescription }>(
    `/api/doctor/appointments/${appointmentId}/prescription`,
    { signal }
  );
}

export type PrescriptionWritePayload = {
  chief_complaint?: string | null;
  diagnosis?: string | null;
  vitals_json?: PrescriptionVitals | null;
  clinical_notes?: string | null;
  general_instructions?: string | null;
  follow_up_date?: string | null;
  amendment_reason?: string | null;
  items: PrescriptionItem[];
  prescribed_tests?: PrescribedLabTestItem[];
};

export function createDoctorAppointmentPrescription(
  appointmentId: number,
  payload: Omit<PrescriptionWritePayload, "amendment_reason">
) {
  return clinicalRequest<{ message: string; prescription: Prescription }>(
    `/api/doctor/appointments/${appointmentId}/prescription`,
    { method: "POST", body: payload }
  );
}

export function amendDoctorPrescription(
  prescriptionId: number,
  payload: PrescriptionWritePayload
) {
  return clinicalRequest<{ message: string; prescription: Prescription }>(
    `/api/doctor/prescriptions/${prescriptionId}`,
    { method: "PATCH", body: payload }
  );
}

export function voidDoctorPrescription(
  prescriptionId: number,
  payload: { reason: string }
) {
  return clinicalRequest<{ message: string; prescription: Prescription }>(
    `/api/doctor/prescriptions/${prescriptionId}/void`,
    { method: "POST", body: payload }
  );
}

export function getDoctorPrescriptionVersions(prescriptionId: number, signal?: AbortSignal) {
  return clinicalRequest<PrescriptionVersionsResponse>(
    `/api/doctor/prescriptions/${prescriptionId}/versions`,
    { signal }
  );
}
