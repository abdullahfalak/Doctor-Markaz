import { API_URL } from "./api";

export type MarketplaceApiResult<T> =
  | { ok: true; status: number; data: T }
  | {
      ok: false;
      status: number;
      unauthorized: boolean;
      aborted?: boolean;
      backendPending: boolean;
      message: string;
    };

export type VerificationStatus =
  | "pending"
  | "under_review"
  | "approved"
  | "rejected"
  | "suspended";

export type DeliveryAssignmentStatus =
  | "pending_acceptance"
  | "accepted"
  | "picking_up"
  | "in_transit"
  | "arrived"
  | "completed"
  | "cancelled";

export type PharmacyOrderStatus =
  | "pending"
  | "accepted"
  | "preparing"
  | "rider_assigned"
  | "out_for_delivery"
  | "delivered"
  | "cancelled"
  | "rejected";

export type LabBookingStatus =
  | "pending"
  | "accepted"
  | "collector_assigned"
  | "sample_collected"
  | "processing"
  | "report_uploaded"
  | "completed"
  | "cancelled"
  | "rejected";

export type PeshawarAreaOption = {
  id: number;
  name: string;
  latitude?: string | number | null;
  longitude?: string | number | null;
};

export type PharmacyPartner = {
  id: number;
  user_id?: number;
  pharmacy_name: string;
  license_number: string;
  area_id?: number | null;
  area_name?: string | null;
  address: string;
  phone: string;
  email?: string | null;
  delivery_available: boolean;
  delivery_fee_pkr: number;
  verification_status: VerificationStatus;
  verification_reason?: string | null;
  is_active: boolean;
  latitude?: number | null;
  longitude?: number | null;
  created_at?: string;
};

export type PharmacyMedicineListing = {
  id: number;
  pharmacy_id: number;
  pharmacy_name: string;
  pharmacy_area?: string | null;
  pharmacy_address?: string | null;
  pharmacy_verified: boolean;
  medicine_name: string;
  generic_name?: string | null;
  strength?: string | null;
  dosage_form?: string | null;
  manufacturer?: string | null;
  unit_price_pkr: number;
  stock_quantity: number;
  in_stock: boolean;
  requires_prescription: boolean;
  is_active?: boolean;
  delivery_available: boolean;
  delivery_fee_pkr: number;
  updated_at?: string;
};

export type PharmacyOrderItem = {
  id?: number;
  medicine_listing_id: number;
  medicine_name: string;
  strength?: string | null;
  quantity: number;
  unit_price_pkr: number;
  line_total_pkr?: number;
};

export type PharmacyOrder = {
  id: number;
  order_reference?: string | null;
  patient_id: number;
  patient_name?: string | null;
  pharmacy_id: number;
  pharmacy_name: string;
  prescription_id?: number | null;
  fulfillment_mode: "home_delivery" | "pickup";
  delivery_address?: string | null;
  delivery_latitude?: number | null;
  delivery_longitude?: number | null;
  location_sharing_enabled: boolean;
  subtotal_pkr: number;
  delivery_fee_pkr: number;
  total_pkr: number;
  payment_method: "cash_on_delivery" | "easypaisa" | "jazzcash" | "bank_transfer";
  payment_status: "pending" | "submitted" | "paid" | "rejected";
  status: PharmacyOrderStatus;
  assigned_rider_id?: number | null;
  assigned_rider_name?: string | null;
  assigned_rider_phone?: string | null;
  items: PharmacyOrderItem[];
  created_at: string;
  updated_at?: string;
};

export type LaboratoryBranch = {
  id: number;
  laboratory_id: number;
  branch_name: string;
  area_name?: string | null;
  address: string;
  phone?: string | null;
  home_collection_available: boolean;
  latitude?: number | null;
  longitude?: number | null;
};

export type LaboratoryPartner = {
  id: number;
  user_id?: number;
  laboratory_name: string;
  registration_number: string;
  area_id?: number | null;
  area_name?: string | null;
  address: string;
  phone: string;
  email?: string | null;
  home_collection_available: boolean;
  home_collection_fee_pkr: number;
  verification_status: VerificationStatus;
  verification_reason?: string | null;
  is_active: boolean;
  branches?: LaboratoryBranch[];
  created_at?: string;
};

export type LaboratoryTestListing = {
  id: number;
  laboratory_id: number;
  laboratory_name: string;
  laboratory_area?: string | null;
  branch_names?: string[];
  laboratory_verified: boolean;
  test_code?: string | null;
  test_name: string;
  category?: string | null;
  sample_type?: string | null;
  turnaround_hours?: number | null;
  price_pkr: number;
  home_collection_available: boolean;
  home_collection_fee_pkr: number;
  preparation_notes?: string | null;
  is_available: boolean;
};

export type LaboratoryBooking = {
  id: number;
  booking_reference?: string | null;
  patient_id: number;
  patient_name?: string | null;
  family_member_id?: number | null;
  family_member_name?: string | null;
  family_member_relationship?: string | null;
  laboratory_id: number;
  laboratory_name: string;
  branch_id?: number | null;
  branch_name?: string | null;
  prescription_id?: number | null;
  collection_mode: "home_sample_collection" | "lab_visit";
  preferred_date: string;
  preferred_time_slot: string;
  collection_address?: string | null;
  collection_latitude?: number | null;
  collection_longitude?: number | null;
  location_sharing_enabled: boolean;
  tests: { test_listing_id: number; test_name: string; price_pkr: number }[];
  collection_fee_pkr: number;
  total_pkr: number;
  status: LabBookingStatus;
  assigned_collector_id?: number | null;
  assigned_collector_name?: string | null;
  assigned_collector_phone?: string | null;
  report_record_id?: number | null;
  report_uploaded_at?: string | null;
  created_at: string;
  updated_at?: string;
};

export type DeliveryRiderPartner = {
  id: number;
  user_id?: number;
  full_name: string;
  phone: string;
  email?: string | null;
  cnic_last4?: string | null;
  vehicle_type: "motorcycle" | "car" | "bicycle" | "van";
  vehicle_plate?: string | null;
  service_type: "pharmacy_delivery" | "lab_collection" | "both";
  primary_area_name?: string | null;
  verification_status: VerificationStatus;
  verification_reason?: string | null;
  is_available: boolean;
  total_completed?: number;
  created_at?: string;
};

export type DeliveryAssignment = {
  id: number;
  assignment_type: "pharmacy_delivery" | "lab_sample_collection";
  reference_id: number;
  reference_code: string;
  partner_name: string;
  pickup_address: string;
  pickup_latitude?: number | null;
  pickup_longitude?: number | null;
  patient_name?: string | null;
  destination_address?: string | null;
  destination_latitude?: number | null;
  destination_longitude?: number | null;
  patient_location_shared: boolean;
  rider_latitude?: number | null;
  rider_longitude?: number | null;
  rider_location_updated_at?: string | null;
  status: DeliveryAssignmentStatus;
  scheduled_window?: string | null;
  created_at: string;
  updated_at?: string;
};

export type MarketplaceComplaint = {
  id: number;
  reporter_role: "patient" | "pharmacy" | "laboratory" | "rider" | string;
  reporter_name: string;
  target_type: "pharmacy" | "laboratory" | "rider" | "order" | "booking" | string;
  target_id?: number | null;
  subject: string;
  description: string;
  status: "open" | "investigating" | "resolved" | "dismissed";
  resolution_note?: string | null;
  created_at: string;
};

export type MarketplacePartnerAuditLog = {
  id: number;
  partner_type: "pharmacy" | "laboratory" | "rider" | string;
  partner_id: number;
  actor_user_id?: number | null;
  actor_role: string;
  actor_name?: string | null;
  action: string;
  previous_status?: string | null;
  new_status: string;
  reason?: string | null;
  created_at: string;
};

export type PatientLocationPreference = {
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  consent_granted: boolean;
  consent_granted_at?: string | null;
  revoked_at?: string | null;
  updated_at?: string | null;
};

export type Coordinates = {
  latitude: number;
  longitude: number;
};

// Bounded viewport for Peshawar metropolitan healthcare coverage
export const PESHAWAR_MAP_BOUNDS = {
  minLat: 33.91,
  maxLat: 34.09,
  minLng: 71.39,
  maxLng: 71.68,
  defaultCenter: { latitude: 34.0083, longitude: 71.5189 }, // Saddar / Central Peshawar
} as const;

export function getAuthHeaders(includeJson = true): HeadersInit {
  const token =
    typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
  return {
    ...(includeJson ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function isRoutePendingResponse(status: number, message: string): boolean {
  if (status === 405 || status === 501) return true;
  if (status === 0) return true;
  const trimmed = String(message || "").trim();
  if (status === 404) {
    if (!trimmed) return true;
    return /route not found|not implemented|cannot (get|post|put|patch|delete)/i.test(
      trimmed
    );
  }
  return /route not found|not implemented|cannot (get|post|put|patch|delete)/i.test(
    trimmed
  );
}

async function requestMarketplace<T>(
  path: string,
  options: RequestInit = {}
): Promise<MarketplaceApiResult<T>> {
  try {
    const res = await fetch(`${API_URL}${path}`, options);
    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        unauthorized: true,
        backendPending: false,
        message: "Your session has expired. Please sign in again.",
      };
    }

    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    const serverMsg =
      (parsed && typeof parsed.message === "string" && parsed.message) || "";

    if (!res.ok) {
      const pending = isRoutePendingResponse(res.status, serverMsg);
      return {
        ok: false,
        status: res.status,
        unauthorized: false,
        backendPending: pending,
        message: pending
          ? `Backend endpoint not yet available (${options.method || "GET"} ${path} returned HTTP ${res.status}). No changes were saved.`
          : serverMsg || `Request failed (${res.status}).`,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: (parsed ?? {}) as T,
    };
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") {
      return {
        ok: false,
        status: 0,
        unauthorized: false,
        aborted: true,
        backendPending: false,
        message: "Request cancelled.",
      };
    }
    return {
      ok: false,
      status: 0,
      unauthorized: false,
      backendPending: true,
      message: "Unable to reach the Doctor Markaz backend API. No data was modified.",
    };
  }
}

export async function fetchPeshawarAreas(
  signal?: AbortSignal
): Promise<MarketplaceApiResult<{ areas: PeshawarAreaOption[] }>> {
  return requestMarketplace<{ areas: PeshawarAreaOption[] }>("/api/public/areas", {
    signal,
  });
}

// ---------- Pharmacy Marketplace & Partner APIs (Planned Endpoints) ----------

export async function listPublicPharmacies(params?: {
  area?: string;
  search?: string;
  signal?: AbortSignal;
}) {
  const qs = new URLSearchParams();
  if (params?.area) qs.set("area", params.area);
  if (params?.search) qs.set("search", params.search);
  const query = qs.toString();
  return requestMarketplace<{
    pharmacies: PharmacyPartner[];
    medicines: PharmacyMedicineListing[];
  }>(`/api/public/pharmacies${query ? `?${query}` : ""}`, {
    signal: params?.signal,
  });
}

export async function registerPharmacyPartner(payload: {
  pharmacy_name: string;
  license_number: string;
  area_id?: number | null;
  address: string;
  phone: string;
  email?: string;
  password: string;
  delivery_available: boolean;
  delivery_fee_pkr: number;
}) {
  return requestMarketplace<{
    message: string;
    token?: string;
    user?: { id: number; name: string; email?: string | null; phone: string; role: string };
    pharmacy?: PharmacyPartner;
  }>(
    "/api/auth/pharmacy/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export async function placePharmacyOrder(payload: {
  pharmacy_id: number;
  prescription_id?: number | null;
  fulfillment_mode: "home_delivery" | "pickup";
  delivery_address?: string;
  delivery_latitude?: number | null;
  delivery_longitude?: number | null;
  location_sharing_enabled: boolean;
  payment_method: "cash_on_delivery" | "easypaisa" | "jazzcash" | "bank_transfer";
  items: { medicine_listing_id: number; quantity: number }[];
}) {
  return requestMarketplace<{ message: string; order?: PharmacyOrder }>(
    "/api/patient/pharmacy-orders",
    {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

export async function listPatientPharmacyOrders(signal?: AbortSignal) {
  return requestMarketplace<{ orders: PharmacyOrder[]; total?: number }>(
    "/api/patient/pharmacy-orders",
    { headers: getAuthHeaders(false), signal }
  );
}

export async function cancelPatientPharmacyOrder(orderId: number) {
  return requestMarketplace<{ message: string; order?: PharmacyOrder }>(
    `/api/patient/pharmacy-orders/${orderId}/cancel`,
    {
      method: "POST",
      headers: getAuthHeaders(false),
    }
  );
}

export async function getPharmacyDashboardOverview(signal?: AbortSignal) {
  return requestMarketplace<{
    pharmacy: PharmacyPartner | null;
    medicines: PharmacyMedicineListing[];
    orders: PharmacyOrder[];
    riders: DeliveryRiderPartner[];
  }>("/api/pharmacy/dashboard", {
    headers: getAuthHeaders(false),
    signal,
  });
}

export async function upsertPharmacyMedicine(payload: {
  id?: number;
  medicine_name: string;
  generic_name?: string;
  strength?: string;
  dosage_form?: string;
  manufacturer?: string;
  unit_price_pkr: number;
  stock_quantity: number;
  requires_prescription: boolean;
  is_active?: boolean;
}) {
  const path = payload.id
    ? `/api/pharmacy/medicines/${payload.id}`
    : "/api/pharmacy/medicines";
  return requestMarketplace<{ message: string; medicine?: PharmacyMedicineListing }>(
    path,
    {
      method: payload.id ? "PUT" : "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

export async function updatePharmacyOrderAction(
  orderId: number,
  payload: { status?: PharmacyOrderStatus; rider_id?: number | null; note?: string }
) {
  return requestMarketplace<{ message: string; order?: PharmacyOrder }>(
    `/api/pharmacy/orders/${orderId}`,
    {
      method: "PATCH",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

// ---------- Laboratory Marketplace & Partner APIs (Planned Endpoints) ----------

export async function listPublicLaboratories(params?: {
  area?: string;
  search?: string;
  home_collection_only?: boolean;
  signal?: AbortSignal;
}) {
  const qs = new URLSearchParams();
  if (params?.area) qs.set("area", params.area);
  if (params?.search) qs.set("search", params.search);
  if (params?.home_collection_only) qs.set("home_collection", "true");
  const query = qs.toString();
  return requestMarketplace<{
    laboratories: LaboratoryPartner[];
    tests: LaboratoryTestListing[];
  }>(`/api/public/laboratories${query ? `?${query}` : ""}`, {
    signal: params?.signal,
  });
}

export async function registerLaboratoryPartner(payload: {
  laboratory_name: string;
  registration_number: string;
  area_id?: number | null;
  address: string;
  phone: string;
  email?: string;
  password: string;
  home_collection_available: boolean;
  home_collection_fee_pkr: number;
}) {
  return requestMarketplace<{
    message: string;
    token?: string;
    user?: { id: number; name: string; email?: string | null; phone: string; role: string };
    laboratory?: LaboratoryPartner;
  }>(
    "/api/auth/laboratory/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export async function createLaboratoryBooking(payload: {
  laboratory_id: number;
  branch_id?: number | null;
  family_member_id?: number | null;
  prescription_id?: number | null;
  collection_mode: "home_sample_collection" | "lab_visit";
  preferred_date: string;
  preferred_time_slot: string;
  collection_address?: string;
  collection_latitude?: number | null;
  collection_longitude?: number | null;
  location_sharing_enabled: boolean;
  test_listing_ids: number[];
}) {
  return requestMarketplace<{ message: string; booking?: LaboratoryBooking }>(
    "/api/patient/laboratory-bookings",
    {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

export async function listPatientLabBookings(signal?: AbortSignal) {
  return requestMarketplace<{ bookings: LaboratoryBooking[]; total?: number }>(
    "/api/patient/laboratory-bookings",
    { headers: getAuthHeaders(false), signal }
  );
}

export async function cancelPatientLabBooking(bookingId: number) {
  return requestMarketplace<{ message: string; booking?: LaboratoryBooking }>(
    `/api/patient/laboratory-bookings/${bookingId}/cancel`,
    {
      method: "POST",
      headers: getAuthHeaders(false),
    }
  );
}

export async function getLaboratoryDashboardOverview(signal?: AbortSignal) {
  return requestMarketplace<{
    laboratory: LaboratoryPartner | null;
    branches: LaboratoryBranch[];
    tests: LaboratoryTestListing[];
    bookings: LaboratoryBooking[];
    collectors: DeliveryRiderPartner[];
  }>("/api/laboratory/dashboard", {
    headers: getAuthHeaders(false),
    signal,
  });
}

export async function createLaboratoryBranch(payload: {
  branch_name: string;
  area_id?: number | null;
  address: string;
  phone?: string;
  home_collection_available: boolean;
  latitude?: number | null;
  longitude?: number | null;
}) {
  return requestMarketplace<{ message: string; branch?: LaboratoryBranch }>(
    "/api/laboratory/branches",
    {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

export async function upsertLaboratoryTest(payload: {
  id?: number;
  test_name: string;
  test_code?: string;
  category?: string;
  sample_type?: string;
  turnaround_hours?: number;
  price_pkr: number;
  preparation_notes?: string;
  is_available: boolean;
}) {
  const path = payload.id
    ? `/api/laboratory/tests/${payload.id}`
    : "/api/laboratory/tests";
  return requestMarketplace<{ message: string; test?: LaboratoryTestListing }>(path, {
    method: payload.id ? "PUT" : "POST",
    headers: getAuthHeaders(true),
    body: JSON.stringify(payload),
  });
}

export async function updateLaboratoryBookingAction(
  bookingId: number,
  payload: {
    status?: LabBookingStatus;
    collector_id?: number | null;
    note?: string;
  }
) {
  return requestMarketplace<{ message: string; booking?: LaboratoryBooking }>(
    `/api/laboratory/bookings/${bookingId}`,
    {
      method: "PATCH",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

export async function uploadLaboratoryReportFile(
  bookingId: number,
  file: File,
  notes?: string
) {
  const formData = new FormData();
  formData.append("file", file);
  if (notes?.trim()) {
    formData.append("notes", notes.trim());
  }
  const token =
    typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
  return requestMarketplace<{ message: string; booking?: LaboratoryBooking }>(
    `/api/laboratory/bookings/${bookingId}/report`,
    {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
    }
  );
}

// ---------- Delivery Rider & Live Location APIs (Planned Endpoints) ----------

export async function registerDeliveryRider(payload: {
  full_name: string;
  phone: string;
  email?: string;
  password: string;
  cnic_number: string;
  vehicle_type: "motorcycle" | "car" | "bicycle" | "van";
  vehicle_plate?: string;
  service_type: "pharmacy_delivery" | "lab_collection" | "both";
  area_id?: number | null;
}) {
  return requestMarketplace<{
    message: string;
    token?: string;
    user?: { id: number; name: string; email?: string | null; phone: string; role: string };
    rider?: DeliveryRiderPartner;
  }>(
    "/api/auth/rider/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export async function getRiderDashboardOverview(signal?: AbortSignal) {
  return requestMarketplace<{
    rider: DeliveryRiderPartner | null;
    active_assignments: DeliveryAssignment[];
    history: DeliveryAssignment[];
  }>("/api/rider/dashboard", {
    headers: getAuthHeaders(false),
    signal,
  });
}

export async function updateRiderAssignmentStatus(
  assignmentId: number,
  status: DeliveryAssignmentStatus
) {
  return requestMarketplace<{ message: string; assignment?: DeliveryAssignment }>(
    `/api/rider/assignments/${assignmentId}/status`,
    {
      method: "PATCH",
      headers: getAuthHeaders(true),
      body: JSON.stringify({ status }),
    }
  );
}

export async function shareRiderAssignmentLocation(
  assignmentId: number,
  coords: Coordinates
) {
  return requestMarketplace<{ message: string; updated_at?: string }>(
    `/api/rider/assignments/${assignmentId}/location`,
    {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(coords),
    }
  );
}

export async function getPatientDeliveryLocation(signal?: AbortSignal) {
  return requestMarketplace<{ preference: PatientLocationPreference | null }>(
    "/api/patient/location-preference",
    { headers: getAuthHeaders(false), signal }
  );
}

export async function savePatientDeliveryLocation(payload: {
  address: string;
  latitude: number | null;
  longitude: number | null;
  consent_granted: boolean;
}) {
  return requestMarketplace<{ message: string }>("/api/patient/location-preference", {
    method: "PUT",
    headers: getAuthHeaders(true),
    body: JSON.stringify(payload),
  });
}

export async function revokePatientLocationSharing() {
  return requestMarketplace<{ message: string }>("/api/patient/location-preference/revoke", {
    method: "POST",
    headers: getAuthHeaders(false),
  });
}

export async function listPatientActiveTracking(signal?: AbortSignal) {
  return requestMarketplace<{ assignments: DeliveryAssignment[] }>(
    "/api/patient/delivery-tracking",
    { headers: getAuthHeaders(false), signal }
  );
}

// ---------- Admin Marketplace Operations APIs (Planned Endpoints) ----------

export async function submitMarketplaceComplaint(payload: {
  target_type: "pharmacy" | "laboratory" | "rider" | "order" | "booking";
  target_id?: number | null;
  subject: string;
  description: string;
}) {
  return requestMarketplace<{ message: string; complaint?: MarketplaceComplaint }>(
    "/api/marketplace/complaints",
    {
      method: "POST",
      headers: getAuthHeaders(true),
      body: JSON.stringify(payload),
    }
  );
}

export async function getAdminMarketplaceOverview(signal?: AbortSignal) {
  return requestMarketplace<{
    pharmacies: PharmacyPartner[];
    laboratories: LaboratoryPartner[];
    riders: DeliveryRiderPartner[];
    orders: PharmacyOrder[];
    bookings: LaboratoryBooking[];
    assignments: DeliveryAssignment[];
    complaints: MarketplaceComplaint[];
    medicine_listings: PharmacyMedicineListing[];
    test_listings: LaboratoryTestListing[];
    audit_logs?: MarketplacePartnerAuditLog[];
  }>("/api/admin/marketplace/overview", {
    headers: getAuthHeaders(false),
    signal,
  });
}

export async function updateAdminMarketplacePartnerStatus(
  partnerType: "pharmacies" | "laboratories" | "riders",
  partnerId: number,
  status: VerificationStatus,
  reason?: string
) {
  return requestMarketplace<{ message: string }>(
    `/api/admin/marketplace/${partnerType}/${partnerId}/status`,
    {
      method: "PATCH",
      headers: getAuthHeaders(true),
      body: JSON.stringify({ status, reason }),
    }
  );
}

export async function updateAdminComplaintStatus(
  complaintId: number,
  status: MarketplaceComplaint["status"],
  resolution_note?: string
) {
  return requestMarketplace<{ message: string }>(
    `/api/admin/marketplace/complaints/${complaintId}`,
    {
      method: "PATCH",
      headers: getAuthHeaders(true),
      body: JSON.stringify({ status, resolution_note }),
    }
  );
}
