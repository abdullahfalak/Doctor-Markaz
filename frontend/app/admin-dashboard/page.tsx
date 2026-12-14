
"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  API_URL,
  formatDate,
  formatTime,
  getStatusClass,
  getImageUrl,
} from "@/lib/api";
import { AdminVerificationSection } from "@/components/AdminVerificationSection";
import AdminPaymentsSection from "@/components/AdminPaymentsSection";

type Stats = {
  total_doctors: number;
  verified_doctors: number;
  total_patients: number;
  total_appointments: number;
  pending_appointments: number;
  confirmed_appointments: number;
};

type Doctor = {
  id: number;
  user_id?: number;
  name: string;
  phone: string;
  email: string | null;
  specialization: string | null;
  specialization_id?: number | null;
  area: string | null;
  area_id?: number | null;
  qualification: string | null;
  experience: number;
  consultation_fee: string | number;
  clinic_name: string | null;
  address?: string | null;
  bio?: string | null;
  profile_image?: string | null;
  is_verified: boolean;
};

type Patient = {
  id: number;
  user_id?: number;
  name: string;
  phone: string;
  email: string | null;
  created_at: string;
};

type Appointment = {
  id: number;
  appointment_date: string;
  appointment_time: string;
  status: string;
  reason: string | null;
  patient_name: string;
  patient_phone: string;
  doctor_name: string;
  clinic_name: string | null;
};

type Specialization = {
  id: number;
  name: string;
};

type Area = {
  id: number;
  name: string;
};

type DoctorForm = {
  name: string;
  phone: string;
  email: string;
  password: string;
  specialization_id: string;
  area_id: string;
  qualification: string;
  experience: string;
  consultation_fee: string;
  clinic_name: string;
  address: string;
  bio: string;
  profile_image: string;
};

const emptyDoctorForm: DoctorForm = {
  name: "",
  phone: "",
  email: "",
  password: "",
  specialization_id: "",
  area_id: "",
  qualification: "",
  experience: "",
  consultation_fee: "",
  clinic_name: "",
  address: "",
  bio: "",
  profile_image: "",
};

export default function AdminDashboard() {
  const router = useRouter();

  const [stats, setStats] = useState<Stats | null>(null);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [specializations, setSpecializations] = useState<Specialization[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);

  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [formError, setFormError] = useState("");

  const [showDoctorModal, setShowDoctorModal] = useState(false);
  const [editingDoctorId, setEditingDoctorId] = useState<number | null>(null);
  const [savingDoctor, setSavingDoctor] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

  const [doctorForm, setDoctorForm] = useState<DoctorForm>({
    ...emptyDoctorForm,
  });
  const [imagePreview, setImagePreview] = useState("");

  // ── Specialization management state ──────────────────────────
  const [specList, setSpecList] = useState<Specialization[]>([]);
  const [specInput, setSpecInput] = useState("");
  const [editingSpecId, setEditingSpecId] = useState<number | null>(null);
  const [editingSpecName, setEditingSpecName] = useState("");
  const [savingSpec, setSavingSpec] = useState(false);
  const [specError, setSpecError] = useState("");
  const [specMessage, setSpecMessage] = useState("");

  // ── Area management state ─────────────────────────────────────
  const [areaList, setAreaList] = useState<Area[]>([]);
  const [areaInput, setAreaInput] = useState("");
  const [editingAreaId, setEditingAreaId] = useState<number | null>(null);
  const [editingAreaName, setEditingAreaName] = useState("");
  const [savingArea, setSavingArea] = useState(false);
  const [deletingAreaId, setDeletingAreaId] = useState<number | null>(null);
  const [areaError, setAreaError] = useState("");
  const [areaMessage, setAreaMessage] = useState("");

  // ── Delete Doctor confirmation dialog state ───────────────────
  const [deleteConfirm, setDeleteConfirm] = useState<{
    doctorId: number;
    doctorName: string;
    appointmentCount: number;
  } | null>(null);
  const [deletingDoctor, setDeletingDoctor] = useState(false);

  // ── Pilot Admin-Assisted Password Reset state ─────────────────
  const [resetTarget, setResetTarget] = useState<{
    userId: number;
    name: string;
    role: "doctor" | "patient";
  } | null>(null);
  const [resetTempPassword, setResetTempPassword] = useState("");
  const [resetConfirmPassword, setResetConfirmPassword] = useState("");
  const [resettingPassword, setResettingPassword] = useState(false);
  const [resetError, setResetError] = useState("");

  const openResetPasswordModal = (target: {
    userId: number;
    name: string;
    role: "doctor" | "patient";
  }) => {
    setResetTarget(target);
    setResetTempPassword("");
    setResetConfirmPassword("");
    setResetError("");
  };

  const closeResetPasswordModal = () => {
    setResetTarget(null);
    setResetTempPassword("");
    setResetConfirmPassword("");
    setResetError("");
  };

  const handleAdminResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;

    setResetError("");
    if (resetTempPassword.length < 8 || resetTempPassword.length > 128 || !resetTempPassword.trim()) {
      setResetError("Temporary password must be between 8 and 128 characters.");
      return;
    }
    if (resetTempPassword !== resetConfirmPassword) {
      setResetError("Passwords do not match.");
      return;
    }

    const token = getToken();
    if (!token) {
      router.push("/login");
      return;
    }

    try {
      setResettingPassword(true);
      const res = await fetch(
        `${API_URL}/api/admin/users/${resetTarget.userId}/reset-password`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ new_password: resetTempPassword }),
        }
      );

      if (res.status === 401 || res.status === 403) {
        router.push("/login");
        return;
      }

      const data = await res.json();
      if (!res.ok) {
        setResetError(data.message || "Failed to reset user password.");
        return;
      }

      setMessage(
        `Temporary password set for ${resetTarget.name}. Active sessions have been signed out.`
      );
      closeResetPasswordModal();
    } catch (err) {
      console.error("Reset password error:", err);
      setResetError("Unable to reach server while resetting password.");
    } finally {
      setResettingPassword(false);
    }
  };

  const getToken = useCallback((): string | null => {
    if (typeof window === "undefined") return null;
    return localStorage.getItem("doctorMarkazToken");
  }, []);

  const loadDoctorFormData = useCallback(async () => {
    const token = getToken();
    if (!token) return;

    try {
      const headers = {
        Authorization: `Bearer ${token}`,
      };

      const [specializationsRes, areasRes] = await Promise.all([
        fetch(`${API_URL}/api/admin/specializations`, { headers }),
        fetch(`${API_URL}/api/admin/areas`, { headers }),
      ]);

      const specializationsData = await specializationsRes.json();
      const areasData = await areasRes.json();

      if (specializationsRes.ok) {
        setSpecializations(specializationsData.specializations || []);
      }

      if (areasRes.ok) {
        setAreas(areasData.areas || []);
      }
    } catch (error) {
      console.error("Doctor form data error:", error);
    }
  }, [getToken]);

  const loadDashboard = useCallback(
    async (silent = false) => {
      const token = getToken();

      if (!token) {
        router.push("/login");
        return;
      }

      try {
        if (!silent) {
          setLoading(true);
        }
        setMessage("");

      const headers = {
        Authorization: `Bearer ${token}`,
      };

      const [statsRes, doctorsRes, patientsRes, appointmentsRes] =
        await Promise.all([
          fetch(`${API_URL}/api/admin/stats`, { headers }),
          fetch(`${API_URL}/api/admin/doctors`, { headers }),
          fetch(`${API_URL}/api/admin/patients`, { headers }),
          fetch(`${API_URL}/api/admin/appointments`, { headers }),
        ]);

      const [statsData, doctorsData, patientsData, appointmentsData] =
        await Promise.all([
          statsRes.json(),
          doctorsRes.json(),
          patientsRes.json(),
          appointmentsRes.json(),
        ]);

      if (!statsRes.ok) {
        throw new Error(statsData.message || "Failed to load statistics.");
      }

      if (!doctorsRes.ok) {
        throw new Error(doctorsData.message || "Failed to load doctors.");
      }

      if (!patientsRes.ok) {
        throw new Error(patientsData.message || "Failed to load patients.");
      }

      if (!appointmentsRes.ok) {
        throw new Error(
          appointmentsData.message || "Failed to load appointments."
        );
      }

      setStats(statsData.stats);
      setDoctors(doctorsData.doctors || []);
      setPatients(patientsData.patients || []);
      setAppointments(appointmentsData.appointments || []);
    } catch (error) {
      console.error("Dashboard loading error:", error);
      setMessage(
        error instanceof Error
          ? error.message
          : "Dashboard data load nahi ho saka."
      );
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [getToken, router]);

  const loadSpecializations = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    try {
      const res = await fetch(`${API_URL}/api/admin/specializations`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) setSpecList(data.specializations || []);
    } catch (err) {
      console.error("Load specializations error:", err);
    }
  }, [getToken]);

  const loadAreas = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    try {
      const res = await fetch(`${API_URL}/api/admin/areas`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) setAreaList(data.areas || []);
    } catch (err) {
      console.error("Load areas error:", err);
    }
  }, [getToken]);

  useEffect(() => {
    const userData = localStorage.getItem("doctorMarkazUser");

    if (!userData) {
      router.push("/login");
      return;
    }

    try {
      const user = JSON.parse(userData);

      if (user.role !== "admin") {
        router.push(
          user.role === "doctor" ? "/doctor-dashboard" : "/dashboard"
        );
        return;
      }

      void Promise.resolve().then(() => {
        void loadDashboard();
        void loadDoctorFormData();
        void loadSpecializations();
        void loadAreas();
      });
    } catch (error) {
      console.error("Admin session error:", error);
      router.push("/login");
    }
  }, [router, loadDashboard, loadDoctorFormData, loadSpecializations, loadAreas]);

  const handleDoctorInput = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >
  ) => {
    const { name, value } = e.target;

    setDoctorForm((previous) => ({
      ...previous,
      [name]: value,
    }));
  };

  const resetDoctorForm = () => {
    setDoctorForm({ ...emptyDoctorForm });
    setImagePreview("");
    setFormError("");
  };

  const openAddDoctor = async () => {
    setMessage("");
    setFormError("");
    setEditingDoctorId(null);
    resetDoctorForm();

    await loadDoctorFormData();
    setShowDoctorModal(true);
  };

  const openEditDoctor = async (doctor: Doctor) => {
    setMessage("");
    setFormError("");
    setEditingDoctorId(doctor.id);

    setDoctorForm({
      name: doctor.name || "",
      phone: doctor.phone || "",
      email: doctor.email || "",
      password: "",
      specialization_id:
        doctor.specialization_id != null
          ? String(doctor.specialization_id)
          : "",
      area_id:
        doctor.area_id != null ? String(doctor.area_id) : "",
      qualification: doctor.qualification || "",
      experience:
        doctor.experience != null ? String(doctor.experience) : "0",
      consultation_fee:
        doctor.consultation_fee != null
          ? String(doctor.consultation_fee)
          : "0",
      clinic_name: doctor.clinic_name || "",
      address: doctor.address || "",
      bio: doctor.bio || "",
      profile_image: doctor.profile_image || "",
    });

    setImagePreview(
      doctor.profile_image ? getImageUrl(doctor.profile_image) || "" : ""
    );

    await loadDoctorFormData();
    setShowDoctorModal(true);
  };

  const closeDoctorModal = () => {
    if (savingDoctor || uploadingImage) return;

    setShowDoctorModal(false);
    setEditingDoctorId(null);
    resetDoctorForm();
  };

  const handleImageUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFormError("");
    setMessage("");

    const allowedTypes = [
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
    ];

    if (!allowedTypes.includes(file.type)) {
      setFormError("Sirf JPG, JPEG, PNG aur WEBP images allowed hain.");
      e.target.value = "";
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setFormError("Image ka size 5 MB se kam hona chahiye.");
      e.target.value = "";
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    setImagePreview(previewUrl);

    const token = getToken();

    if (!token) {
      router.push("/login");
      return;
    }

    try {
      setUploadingImage(true);

      const formData = new FormData();
      formData.append("image", file);

      const response = await fetch(`${API_URL}/api/admin/upload-image`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Image upload failed.");
      }

      setDoctorForm((previous) => ({
        ...previous,
        profile_image: data.imageUrl || "",
      }));

      setMessage("Profile image upload ho gayi hai.");
    } catch (error) {
      console.error("Image upload error:", error);
      setFormError(
        error instanceof Error
          ? error.message
          : "Image upload nahi ho saki."
      );
      setImagePreview("");
    } finally {
      setUploadingImage(false);
      e.target.value = "";
    }
  };

  const saveDoctor = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    const token = getToken();

    if (!token) {
      router.push("/login");
      return;
    }

    setFormError("");
    setMessage("");

    if (
      !doctorForm.name.trim() ||
      !doctorForm.phone.trim() ||
      !doctorForm.specialization_id ||
      !doctorForm.area_id
    ) {
      setFormError(
        "Doctor name, phone, specialization aur area required hain."
      );
      return;
    }

    if (editingDoctorId === null && !doctorForm.password.trim()) {
      setFormError("Naye doctor ke liye password required hai.");
      return;
    }

    if (
      editingDoctorId === null &&
      doctorForm.password.length < 6
    ) {
      setFormError("Password kam az kam 6 characters ka hona chahiye.");
      return;
    }

    if (uploadingImage) {
      setFormError("Image upload complete hone ka intezar karein.");
      return;
    }

    const payload = {
      name: doctorForm.name.trim(),
      phone: doctorForm.phone.trim(),
      email: doctorForm.email.trim() || null,
      specialization_id: Number(doctorForm.specialization_id),
      area_id: Number(doctorForm.area_id),
      qualification: doctorForm.qualification.trim() || null,
      experience: doctorForm.experience
        ? Number(doctorForm.experience)
        : 0,
      consultation_fee: doctorForm.consultation_fee
        ? Number(doctorForm.consultation_fee)
        : 0,
      clinic_name: doctorForm.clinic_name.trim() || null,
      address: doctorForm.address.trim() || null,
      bio: doctorForm.bio.trim() || null,
      profile_image: doctorForm.profile_image || null,
    };

    try {
      setSavingDoctor(true);

      const isEditing = editingDoctorId !== null;
      const url = isEditing
        ? `${API_URL}/api/admin/doctors/${editingDoctorId}`
        : `${API_URL}/api/admin/doctors`;

      const body = isEditing
        ? payload
        : {
            ...payload,
            password: doctorForm.password,
            is_verified: false,
          };

      const response = await fetch(url, {
        method: isEditing ? "PUT" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });

      const data = await response.json();

     if (!response.ok) {
  console.error("ADD DOCTOR API ERROR:", {
    status: response.status,
    response: data,
  });

  throw new Error(
    data.error || data.message ||
      (isEditing
        ? "Doctor update nahi ho saka."
        : "Doctor add nahi ho saka.")
  );
}

      setShowDoctorModal(false);
      setEditingDoctorId(null);
      resetDoctorForm();

      setMessage(
        isEditing
          ? "Doctor ki details successfully update ho gayi hain."
          : "Doctor successfully add ho gaya hai. Abhi verification pending hai."
      );

      await loadDashboard();
    } catch (error) {
      console.error("Save doctor error:", error);
      setFormError(
        error instanceof Error
          ? error.message
          : "Server se connection nahi ho saka."
      );
    } finally {
      setSavingDoctor(false);
    }
  };

  const verifyDoctor = async (doctorId: number, verify: boolean) => {
    const token = getToken();
    if (!token) return;

    try {
      const response = await fetch(
        `${API_URL}/api/admin/doctors/${doctorId}/${
          verify ? "verify" : "unverify"
        }`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Verification action failed.");
      }

      setMessage(
        verify
          ? "Doctor successfully verify ho gaya."
          : "Doctor ki verification remove ho gayi."
      );

      await loadDashboard();
    } catch (error) {
      console.error("Verify doctor error:", error);
      alert(
        error instanceof Error
          ? error.message
          : "Server se connection nahi ho saka."
      );
    }
  };

  const updateAppointmentStatus = async (
    appointmentId: number,
    status: string
  ) => {
    const token = getToken();
    if (!token) return;

    try {
      const response = await fetch(
        `${API_URL}/api/admin/appointments/${appointmentId}/status`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ status }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Status update failed.");
      }

      setMessage("Appointment status update ho gaya.");
      await loadDashboard();
    } catch (error) {
      console.error("Appointment update error:", error);
      alert(
        error instanceof Error
          ? error.message
          : "Server se connection nahi ho saka."
      );
    }
  };

  // ═══════════════════════════════════════════════════════════
  // SPECIALIZATION MANAGEMENT
  // ═══════════════════════════════════════════════════════════

  const addSpecialization = async () => {
    const token = getToken();
    if (!token) return;

    setSpecError("");
    setSpecMessage("");

    if (!specInput.trim()) {
      setSpecError("Specialization name is required.");
      return;
    }

    setSavingSpec(true);
    try {
      const res = await fetch(`${API_URL}/api/admin/specializations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: specInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to add.");
      setSpecMessage(data.message);
      setSpecInput("");
      await loadSpecializations();
      // Also refresh doctor form dropdowns
      await loadDoctorFormData();
    } catch (err) {
      setSpecError(err instanceof Error ? err.message : "Server error.");
    } finally {
      setSavingSpec(false);
    }
  };

  const startEditSpec = (spec: Specialization) => {
    setEditingSpecId(spec.id);
    setEditingSpecName(spec.name);
    setSpecError("");
    setSpecMessage("");
  };

  const cancelEditSpec = () => {
    setEditingSpecId(null);
    setEditingSpecName("");
  };

  const saveEditSpec = async (id: number) => {
    const token = getToken();
    if (!token) return;

    setSpecError("");
    setSpecMessage("");

    if (!editingSpecName.trim()) {
      setSpecError("Specialization name cannot be empty.");
      return;
    }

    setSavingSpec(true);
    try {
      const res = await fetch(`${API_URL}/api/admin/specializations/${id}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: editingSpecName.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update.");
      setSpecMessage(data.message);
      setEditingSpecId(null);
      setEditingSpecName("");
      await loadSpecializations();
      await loadDoctorFormData();
    } catch (err) {
      setSpecError(err instanceof Error ? err.message : "Server error.");
    } finally {
      setSavingSpec(false);
    }
  };

  const deleteSpecialization = async (id: number, name: string) => {
    if (!confirm(`Delete specialization "${name}"? This cannot be undone.`))
      return;

    const token = getToken();
    if (!token) return;

    setSpecError("");
    setSpecMessage("");

    try {
      const res = await fetch(`${API_URL}/api/admin/specializations/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to delete.");
      setSpecMessage(data.message);
      await loadSpecializations();
      await loadDoctorFormData();
    } catch (err) {
      setSpecError(err instanceof Error ? err.message : "Server error.");
    }
  };

  // ═══════════════════════════════════════════════════════════
  // AREA MANAGEMENT
  // ═══════════════════════════════════════════════════════════

  const addArea = async () => {
    const token = getToken();
    if (!token) return;

    setAreaError("");
    setAreaMessage("");

    const trimmedArea = areaInput.trim().replace(/\s+/g, " ");
    if (!trimmedArea) {
      setAreaError("Area name is required.");
      return;
    }
    if (trimmedArea.length < 2 || trimmedArea.length > 100) {
      setAreaError("Area name must be between 2 and 100 characters.");
      return;
    }

    setSavingArea(true);
    try {
      const res = await fetch(`${API_URL}/api/admin/areas`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: trimmedArea }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to add.");
      setAreaMessage(data.message);
      setAreaInput("");
      await loadAreas();
      await loadDoctorFormData();
    } catch (err) {
      setAreaError(err instanceof Error ? err.message : "Server error.");
    } finally {
      setSavingArea(false);
    }
  };

  const startEditArea = (area: Area) => {
    setEditingAreaId(area.id);
    setEditingAreaName(area.name);
    setAreaError("");
    setAreaMessage("");
  };

  const cancelEditArea = () => {
    setEditingAreaId(null);
    setEditingAreaName("");
  };

  const saveEditArea = async (id: number) => {
    const token = getToken();
    if (!token) return;

    setAreaError("");
    setAreaMessage("");

    const trimmedEdit = editingAreaName.trim().replace(/\s+/g, " ");
    if (!trimmedEdit) {
      setAreaError("Area name cannot be empty.");
      return;
    }
    if (trimmedEdit.length < 2 || trimmedEdit.length > 100) {
      setAreaError("Area name must be between 2 and 100 characters.");
      return;
    }

    setSavingArea(true);
    try {
      const res = await fetch(`${API_URL}/api/admin/areas/${id}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: trimmedEdit }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update.");
      setAreaMessage(data.message);
      setEditingAreaId(null);
      setEditingAreaName("");
      await loadAreas();
      await loadDoctorFormData();
    } catch (err) {
      setAreaError(err instanceof Error ? err.message : "Server error.");
    } finally {
      setSavingArea(false);
    }
  };

  const deleteArea = async (id: number, name: string) => {
    if (!confirm(`Delete area "${name}"? This cannot be undone.`)) return;

    const token = getToken();
    if (!token) return;

    setAreaError("");
    setAreaMessage("");
    setDeletingAreaId(id);

    try {
      const res = await fetch(`${API_URL}/api/admin/areas/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to delete.");
      setAreaMessage(data.message);
      await loadAreas();
      await loadDoctorFormData();
    } catch (err) {
      setAreaError(err instanceof Error ? err.message : "Server error.");
    } finally {
      setDeletingAreaId(null);
    }
  };

  // ═══════════════════════════════════════════════════════════
  // DELETE / DEACTIVATE DOCTOR
  // ═══════════════════════════════════════════════════════════

  /**
   * Fetch appointment count for a doctor, then open the
   * confirmation dialog with the correct options.
   */
  const openDeleteConfirm = async (doctor: Doctor) => {
    const token = getToken();
    if (!token) return;

    setMessage("");

    try {
      // Fetch fresh appointment count from the backend
      const res = await fetch(
        `${API_URL}/api/admin/appointments`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();

      const count: number = res.ok
        ? (data.appointments || []).filter(
            (a: { doctor_id: number }) => a.doctor_id === doctor.id
          ).length
        : 0;

      setDeleteConfirm({
        doctorId: doctor.id,
        doctorName: doctor.name,
        appointmentCount: count,
      });
    } catch {
      setDeleteConfirm({
        doctorId: doctor.id,
        doctorName: doctor.name,
        appointmentCount: -1, // unknown — treat as has appointments (safe default)
      });
    }
  };

  /**
   * Deactivate: sets is_verified = FALSE.
   * Safe for any doctor — preserves all records.
   */
  const deactivateDoctor = async () => {
    if (!deleteConfirm) return;

    const token = getToken();
    if (!token) { router.push("/login"); return; }

    setDeletingDoctor(true);
    try {
      const res = await fetch(
        `${API_URL}/api/admin/doctors/${deleteConfirm.doctorId}/deactivate`,
        { method: "PATCH", headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to deactivate.");

      setDeleteConfirm(null);
      setMessage(data.message);
      await loadDashboard();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Server error.");
      setDeleteConfirm(null);
    } finally {
      setDeletingDoctor(false);
    }
  };

  /**
   * Permanent delete: only allowed when appointment count is 0.
   * Backend enforces the same rule independently.
   */
  const permanentlyDeleteDoctor = async () => {
    if (!deleteConfirm) return;

    const token = getToken();
    if (!token) { router.push("/login"); return; }

    setDeletingDoctor(true);
    try {
      const res = await fetch(
        `${API_URL}/api/admin/doctors/${deleteConfirm.doctorId}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to delete.");

      setDeleteConfirm(null);
      setMessage(data.message);
      await loadDashboard();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Server error.");
      setDeleteConfirm(null);
    } finally {
      setDeletingDoctor(false);
    }
  };

  const logout = () => {
    localStorage.removeItem("doctorMarkazToken");
    localStorage.removeItem("doctorMarkazUser");
    router.push("/login");
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-100 flex items-center justify-center">
        <div className="rounded-2xl bg-white p-8 text-center shadow">
          <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-blue-200 border-t-blue-600" />
          <p className="text-lg font-semibold text-gray-700">
            Loading Admin Dashboard...
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased pb-16">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 backdrop-blur-md shadow-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 sm:px-6 py-3 sm:py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-xs shrink-0">
              <svg className="w-4 h-4 sm:w-5 sm:h-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-xl font-extrabold text-[#1E293B] tracking-tight block leading-none truncate">
                Doctor <span className="text-[#0F766E]">Markaz</span>
              </h1>
              <p className="text-[9px] sm:text-[10px] font-bold text-teal-700 uppercase tracking-widest block mt-0.5">
                Admin Portal
              </p>
            </div>
          </div>

          <button
            onClick={logout}
            className="rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-xs sm:text-sm font-bold text-rose-600 hover:bg-rose-50 transition cursor-pointer shrink-0"
          >
            Sign Out
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8">
        {message && (
          <div className="mb-6 flex items-start justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm text-emerald-800 break-words">
            <p className="flex-1">{message}</p>
            <button
              type="button"
              onClick={() => setMessage("")}
              className="font-bold text-emerald-800 hover:text-emerald-950 px-1"
              aria-label="Dismiss message"
            >
              ×
            </button>
          </div>
        )}

        {/* Statistics */}
        <section className="mb-8 sm:mb-10 grid grid-cols-2 gap-3 sm:gap-4 sm:grid-cols-3 xl:grid-cols-6">
          {[
            {
              label: "Doctors",
              value: stats?.total_doctors ?? 0,
              color: "text-slate-800",
            },
            {
              label: "Verified Doctors",
              value: stats?.verified_doctors ?? 0,
              color: "text-emerald-700",
            },
            {
              label: "Patients",
              value: stats?.total_patients ?? 0,
              color: "text-slate-800",
            },
            {
              label: "Appointments",
              value: stats?.total_appointments ?? 0,
              color: "text-slate-800",
            },
            {
              label: "Pending",
              value: stats?.pending_appointments ?? 0,
              color: "text-amber-600",
            },
            {
              label: "Confirmed",
              value: stats?.confirmed_appointments ?? 0,
              color: "text-[#0F766E]",
            },
          ].map((item) => (
            <div key={item.label} className="rounded-xl sm:rounded-2xl border border-slate-200/80 bg-white p-3.5 sm:p-5 shadow-2xs">
              <p className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">{item.label}</p>
              <h2 className={`mt-1 sm:mt-2 text-xl sm:text-3xl font-black ${item.color}`}>
                {item.value}
              </h2>
            </div>
          ))}
        </section>

        {/* Doctor PMDC Verification Queue */}
        <AdminVerificationSection onVerificationChanged={() => loadDashboard(true)} />

        {/* Payment Monitoring & Cash Reconciliation */}
        <AdminPaymentsSection
          onUnauthorized={() => {
            localStorage.removeItem("doctorMarkazToken");
            localStorage.removeItem("doctorMarkazUser");
            router.push("/login");
          }}
        />

        {/* Doctor Management */}
        <section className="mb-8 sm:mb-10 overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
          <div className="flex flex-col gap-3 sm:gap-4 border-b border-slate-100 p-4 sm:px-6 sm:py-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                Doctor Management
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Doctors ko add, edit aur verify karein.
              </p>
            </div>

            <button
              onClick={openAddDoctor}
              className="w-full sm:w-auto inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition min-h-[40px] cursor-pointer"
            >
              + Add Doctor
            </button>
          </div>

          <div className="overflow-x-auto min-w-0 max-w-full">
            <table className="w-full text-left">
              <thead className="bg-slate-50 border-b border-slate-200/70">
                <tr>
                  {[
                    "Doctor",
                    "Phone",
                    "Specialization",
                    "Area",
                    "Fee",
                    "Status",
                    "Actions",
                  ].map((heading) => (
                    <th
                      key={heading}
                      className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-600"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {doctors.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-xs sm:text-sm text-slate-400">
                      No doctors found.
                    </td>
                  </tr>
                ) : (
                  doctors.map((doctor) => (
                    <tr key={doctor.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-4 sm:px-6 py-3.5">
                        <div className="flex items-center gap-3">
                          {getImageUrl(doctor.profile_image) ? (
                            <Image
                              src={getImageUrl(doctor.profile_image)!}
                              alt={doctor.name}
                              width={40}
                              height={40}
                              unoptimized
                              className="h-10 w-10 rounded-full border border-teal-200/60 object-cover shrink-0"
                            />
                          ) : (
                            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-teal-50 border border-teal-200/60 font-bold text-[#0F766E] text-xs shrink-0">
                              {doctor.name?.charAt(0)?.toUpperCase() || "D"}
                            </div>
                          )}

                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 text-xs sm:text-sm truncate">
                              {doctor.name}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {doctor.qualification || "N/A"}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700">
                        {doctor.phone}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700 whitespace-nowrap">
                        {doctor.specialization || "N/A"}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700 whitespace-nowrap">
                        {doctor.area || "N/A"}
                      </td>
                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs sm:text-sm font-semibold text-slate-800">
                        Rs. {doctor.consultation_fee}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                        {doctor.is_verified ? (
                          <span className="inline-flex rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                            Verified
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                            Pending
                          </span>
                        )}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditDoctor(doctor)}
                            className="rounded-lg bg-[#0F766E] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#115E59]"
                          >
                            Edit
                          </button>

                          {doctor.is_verified ? (
                            <button
                              type="button"
                              onClick={() => verifyDoctor(doctor.id, false)}
                              className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-1.5 text-xs font-bold text-rose-700 transition hover:bg-rose-100"
                            >
                              Unverify
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => verifyDoctor(doctor.id, true)}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-emerald-700"
                            >
                              Verify
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void openDeleteConfirm(doctor)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
                          >
                            Delete
                          </button>

                          {typeof doctor.user_id === "number" && doctor.user_id > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                openResetPasswordModal({
                                  userId: doctor.user_id as number,
                                  name: doctor.name,
                                  role: "doctor",
                                })
                              }
                              className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100 cursor-pointer"
                            >
                              Reset PW
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Patients */}
        <section className="mb-8 sm:mb-10 overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
          <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
            <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">Patients</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Registered patients in Doctor Markaz.
            </p>
          </div>

          <div className="overflow-x-auto min-w-0 max-w-full">
            <table className="w-full text-left">
              <thead className="bg-slate-50 border-b border-slate-200/70">
                <tr>
                  {["Name", "Phone", "Email", "Registered", "Actions"].map((heading) => (
                    <th
                      key={heading}
                      className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-600"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {patients.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-8 text-center text-xs sm:text-sm text-slate-400">
                      No patients found.
                    </td>
                  </tr>
                ) : (
                  patients.map((patient) => (
                    <tr key={patient.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-4 sm:px-6 py-3.5 font-bold text-slate-900 text-xs sm:text-sm">
                        {patient.name}
                      </td>
                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700">
                        {patient.phone}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700">
                        {patient.email || "N/A"}
                      </td>
                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs text-slate-500">
                        {formatDate(patient.created_at)}
                      </td>
                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5">
                        {typeof patient.user_id === "number" && patient.user_id > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              openResetPasswordModal({
                                userId: patient.user_id as number,
                                name: patient.name,
                                role: "patient",
                              })
                            }
                            className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100 cursor-pointer"
                          >
                            Reset PW
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Appointments */}
        <section className="mb-8 sm:mb-10 overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
          <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
            <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
              All Appointments
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Tamam patient appointments manage karein.
            </p>
          </div>

          <div className="overflow-x-auto min-w-0 max-w-full">
            <table className="w-full text-left">
              <thead className="bg-slate-50 border-b border-slate-200/70">
                <tr>
                  {[
                    "Patient",
                    "Doctor",
                    "Date",
                    "Time",
                    "Reason",
                    "Status",
                    "Action",
                  ].map((heading) => (
                    <th
                      key={heading}
                      className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs font-bold uppercase tracking-wider text-slate-600"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {appointments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-8 text-center text-xs sm:text-sm text-slate-400">
                      No appointments found.
                    </td>
                  </tr>
                ) : (
                  appointments.map((appointment) => (
                    <tr key={appointment.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-4 sm:px-6 py-3.5">
                        <p className="font-bold text-slate-900 text-xs sm:text-sm">
                          {appointment.patient_name}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {appointment.patient_phone}
                        </p>
                      </td>

                      <td className="px-4 sm:px-6 py-3.5">
                        <p className="font-bold text-slate-900 text-xs sm:text-sm">
                          {appointment.doctor_name}
                        </p>
                        {appointment.clinic_name && (
                          <p className="text-[11px] text-slate-500">
                            {appointment.clinic_name}
                          </p>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700">
                        {formatDate(appointment.appointment_date)}
                      </td>
                      <td className="whitespace-nowrap px-4 sm:px-6 py-3.5 text-xs sm:text-sm text-slate-700">
                        {formatTime(appointment.appointment_time)}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 text-xs text-slate-700 max-w-xs truncate">
                        {appointment.reason || "N/A"}
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold capitalize ${getStatusClass(
                            appointment.status
                          )}`}
                        >
                          {appointment.status}
                        </span>
                      </td>
                      <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                        <select
                          value={appointment.status}
                          onChange={(e) =>
                            updateAppointmentStatus(
                              appointment.id,
                              e.target.value
                            )
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                        >
                          <option value="pending">Pending</option>
                          <option value="confirmed">Confirmed</option>
                          <option value="completed">Completed</option>
                          <option value="cancelled">Cancelled</option>
                        </select>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ═══════════════════════════════════════════════════
          MANAGE SPECIALIZATIONS & AREAS
      ═══════════════════════════════════════════════════ */}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 pb-12">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">

          {/* ─── Specializations ─────────────────────────── */}
          <section className="overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
            <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
              <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                Manage Specializations
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Add, edit, or remove medical specializations.
              </p>
            </div>

            <div className="p-4 sm:p-6">
              {/* Messages */}
              {specError && (
                <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-700">
                  {specError}
                </div>
              )}
              {specMessage && (
                <div className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800">
                  <span>{specMessage}</span>
                  <button
                    type="button"
                    onClick={() => setSpecMessage("")}
                    className="font-bold text-emerald-800 hover:text-emerald-950 px-1"
                    aria-label="Dismiss"
                  >×</button>
                </div>
              )}

              {/* Add new */}
              <div className="mb-5 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={specInput}
                  onChange={(e) => setSpecInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addSpecialization(); }}}
                  placeholder="New specialization name"
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                />
                <button
                  type="button"
                  onClick={() => void addSpecialization()}
                  disabled={savingSpec}
                  className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white transition disabled:opacity-50 cursor-pointer"
                >
                  {savingSpec ? "Adding…" : "+ Add"}
                </button>
              </div>

              {/* List */}
              <div className="space-y-2">
                {specList.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-400">
                    No specializations found.
                  </p>
                ) : (
                  specList.map((spec) => (
                    <div
                      key={spec.id}
                      className="flex flex-wrap sm:flex-nowrap items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3 sm:px-4 sm:py-2.5"
                    >
                      {editingSpecId === spec.id ? (
                        <>
                          <input
                            type="text"
                            value={editingSpecName}
                            onChange={(e) => setEditingSpecName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); void saveEditSpec(spec.id); }
                              if (e.key === "Escape") cancelEditSpec();
                            }}
                            autoFocus
                            className="flex-1 min-h-[38px] rounded-lg border border-teal-300 px-3 py-1.5 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-teal-100"
                          />
                          <button
                            type="button"
                            onClick={() => void saveEditSpec(spec.id)}
                            disabled={savingSpec}
                            className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {savingSpec ? "…" : "Save"}
                          </button>
                          <button
                            type="button"
                            onClick={cancelEditSpec}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="flex-1 text-xs sm:text-sm font-semibold text-slate-800 min-w-0 truncate">
                            {spec.name}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditSpec(spec)}
                              className="rounded-lg bg-teal-50 px-3 py-1 text-xs font-bold text-[#0F766E] hover:bg-teal-100 transition"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteSpecialization(spec.id, spec.name)}
                              className="rounded-lg bg-rose-50 px-3 py-1 text-xs font-bold text-rose-600 hover:bg-rose-100 transition"
                            >
                              Delete
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* ─── Areas ───────────────────────────────────── */}
          <section className="overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
            <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
              <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                Manage Peshawar Areas
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Add, edit, or remove Peshawar localities (e.g. Hayatabad, University Town, Saddar, Peshawar Cantt, Dabgari Gardens, Board Bazaar, Peshawar City). Legacy non-Peshawar areas remain hidden from public search.
              </p>
            </div>

            <div className="p-4 sm:p-6">
              {/* Messages */}
              {areaError && (
                <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-700">
                  {areaError}
                </div>
              )}
              {areaMessage && (
                <div className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800">
                  <span>{areaMessage}</span>
                  <button
                    type="button"
                    onClick={() => setAreaMessage("")}
                    className="font-bold text-emerald-800 hover:text-emerald-950 px-1"
                    aria-label="Dismiss"
                  >×</button>
                </div>
              )}

              {/* Add new */}
              <div className="mb-5 flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={areaInput}
                  onChange={(e) => setAreaInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addArea(); }}}
                  placeholder="New Peshawar locality (e.g. Hayatabad)"
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                />
                <button
                  type="button"
                  onClick={() => void addArea()}
                  disabled={savingArea}
                  className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white transition disabled:opacity-50 cursor-pointer"
                >
                  {savingArea ? "Adding…" : "+ Add"}
                </button>
              </div>

              {/* List */}
              <div className="space-y-2">
                {areaList.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-400">
                    No areas found.
                  </p>
                ) : (
                  areaList.map((area) => (
                    <div
                      key={area.id}
                      className="flex flex-wrap sm:flex-nowrap items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3 sm:px-4 sm:py-2.5"
                    >
                      {editingAreaId === area.id ? (
                        <>
                          <input
                            type="text"
                            value={editingAreaName}
                            onChange={(e) => setEditingAreaName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); void saveEditArea(area.id); }
                              if (e.key === "Escape") cancelEditArea();
                            }}
                            autoFocus
                            className="flex-1 min-h-[38px] rounded-lg border border-teal-300 px-3 py-1.5 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-teal-100"
                          />
                          <button
                            type="button"
                            onClick={() => void saveEditArea(area.id)}
                            disabled={savingArea}
                            className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {savingArea ? "…" : "Save"}
                          </button>
                          <button
                            type="button"
                            onClick={cancelEditArea}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="flex-1 text-xs sm:text-sm font-semibold text-slate-800 min-w-0 truncate">
                            {area.name}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditArea(area)}
                              className="rounded-lg bg-teal-50 px-3 py-1 text-xs font-bold text-[#0F766E] hover:bg-teal-100 transition"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteArea(area.id, area.name)}
                              disabled={deletingAreaId === area.id}
                              className="rounded-lg bg-rose-50 px-3 py-1 text-xs font-bold text-rose-600 hover:bg-rose-100 disabled:opacity-50 transition cursor-pointer"
                            >
                              {deletingAreaId === area.id ? "Deleting…" : "Delete"}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

        </div>
      </div>

      {/* ═══════════════════════════════════════════════
          DELETE / DEACTIVATE DOCTOR CONFIRMATION DIALOG
      ═══════════════════════════════════════════════ */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl sm:rounded-3xl bg-white shadow-2xl overflow-hidden">

            {/* Header */}
            <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5">
              <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                Remove Doctor
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Choose how to remove this doctor account.
              </p>
            </div>

            <div className="p-4 sm:px-6 sm:py-5">

              {/* Doctor name */}
              <div className="mb-4 sm:mb-5 rounded-xl bg-slate-50 border border-slate-200/80 p-3 sm:px-4 sm:py-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Doctor</p>
                <p className="mt-0.5 font-bold text-slate-900 text-sm sm:text-base">
                  {deleteConfirm.doctorName}
                </p>
              </div>

              {/* Branch: has appointments vs zero appointments */}
              {deleteConfirm.appointmentCount !== 0 ? (
                /* ── HAS APPOINTMENTS: Deactivate only ─────── */
                <>
                  <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 sm:px-4 sm:py-3">
                    <p className="text-xs sm:text-sm font-bold text-amber-800">
                      ⚠ Permanent deletion is not available
                    </p>
                    <p className="mt-1 text-xs text-amber-700 leading-relaxed">
                      This doctor has{" "}
                      <span className="font-bold">
                        {deleteConfirm.appointmentCount === -1
                          ? "existing"
                          : deleteConfirm.appointmentCount}
                      </span>{" "}
                      appointment record
                      {deleteConfirm.appointmentCount !== 1 ? "s" : ""}.
                      Deleting would permanently erase that history.
                    </p>
                  </div>

                  <div className="mb-5 rounded-xl border border-teal-100 bg-teal-50/50 p-3 sm:px-4 sm:py-3">
                    <p className="text-xs sm:text-sm font-bold text-[#0F766E]">
                      Deactivate instead
                    </p>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      The doctor will be hidden from all public listings
                      immediately. All appointment records, availability,
                      and account data are preserved and can be restored
                      by clicking <strong>Verify</strong> again.
                    </p>
                  </div>

                  <div className="flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-3">
                    <button
                      type="button"
                      onClick={() => setDeleteConfirm(null)}
                      disabled={deletingDoctor}
                      className="w-full sm:flex-1 min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void deactivateDoctor()}
                      disabled={deletingDoctor}
                      className="w-full sm:flex-1 min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-600 px-4 py-2.5 text-xs sm:text-sm font-bold text-white transition disabled:opacity-50"
                    >
                      {deletingDoctor ? "Deactivating…" : "Deactivate Doctor"}
                    </button>
                  </div>
                </>
              ) : (
                /* ── ZERO APPOINTMENTS: Both options ───────── */
                <>
                  <div className="mb-4 rounded-xl border border-emerald-100 bg-emerald-50 p-3 sm:px-4 sm:py-3">
                    <p className="text-xs sm:text-sm font-semibold text-emerald-800">
                      ✓ This doctor has no appointment history.
                      Both options are available.
                    </p>
                  </div>

                  {/* Option A: Deactivate */}
                  <div className="mb-3.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:p-4">
                    <p className="text-xs sm:text-sm font-bold text-slate-800">
                      Option A — Deactivate (Recommended)
                    </p>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      Hides the doctor from public listings. Account and
                      all data are preserved. Reversible at any time.
                    </p>
                    <button
                      type="button"
                      onClick={() => void deactivateDoctor()}
                      disabled={deletingDoctor}
                      className="mt-2.5 w-full min-h-[40px] rounded-xl bg-amber-500 hover:bg-amber-600 px-4 py-2 text-xs font-bold text-white transition disabled:opacity-50"
                    >
                      {deletingDoctor ? "Deactivating…" : "Deactivate Doctor"}
                    </button>
                  </div>

                  {/* Option B: Permanent delete */}
                  <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-3.5 sm:p-4">
                    <p className="text-xs sm:text-sm font-bold text-rose-800">
                      Option B — Permanently Delete
                    </p>
                    <p className="mt-1 text-xs text-rose-700 leading-relaxed">
                      Removes the doctor account and all associated data
                      from the database. <strong>This cannot be undone.</strong>
                    </p>
                    <button
                      type="button"
                      onClick={() => void permanentlyDeleteDoctor()}
                      disabled={deletingDoctor}
                      className="mt-2.5 w-full min-h-[40px] rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs font-bold text-white transition disabled:opacity-50"
                    >
                      {deletingDoctor
                        ? "Deleting…"
                        : `Permanently Delete "${deleteConfirm.doctorName}"`}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setDeleteConfirm(null)}
                    disabled={deletingDoctor}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Doctor Modal */}
      {showDoctorModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4">
          <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl sm:rounded-3xl bg-white shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white/95 backdrop-blur-md p-4 sm:px-6 sm:py-5">
              <div>
                <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                  {editingDoctorId !== null ? "Edit Doctor" : "Add New Doctor"}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {editingDoctorId !== null
                    ? "Doctor ki information update karein."
                    : "Doctor ki information enter karein."}
                </p>
              </div>

              <button
                type="button"
                onClick={closeDoctorModal}
                disabled={savingDoctor || uploadingImage}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 text-lg font-bold disabled:opacity-50 cursor-pointer"
                aria-label="Close form"
              >
                ×
              </button>
            </div>

            <form onSubmit={saveDoctor} className="p-4 sm:p-6">
              {formError && (
                <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-700 break-words">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:gap-5 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Doctor Name *
                  </label>
                  <input
                    type="text"
                    name="name"
                    value={doctorForm.name}
                    onChange={handleDoctorInput}
                    required
                    placeholder="Dr. Ahmad Khan"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Phone *
                  </label>
                  <input
                    type="tel"
                    inputMode="tel"
                    name="phone"
                    value={doctorForm.phone}
                    onChange={handleDoctorInput}
                    required
                    placeholder="03001234567"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Email
                  </label>
                  <input
                    type="email"
                    name="email"
                    value={doctorForm.email}
                    onChange={handleDoctorInput}
                    placeholder="doctor@example.com"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                {editingDoctorId === null && (
                  <div>
                    <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                      Password *
                    </label>
                    <input
                      type="password"
                      name="password"
                      value={doctorForm.password}
                      onChange={handleDoctorInput}
                      required
                      minLength={6}
                      placeholder="Minimum 6 characters"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Specialization *
                  </label>
                  <select
                    name="specialization_id"
                    value={doctorForm.specialization_id}
                    onChange={handleDoctorInput}
                    required
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  >
                    <option value="">Select Specialization</option>
                    {specializations.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Peshawar Area *
                  </label>
                  <select
                    name="area_id"
                    value={doctorForm.area_id}
                    onChange={handleDoctorInput}
                    required
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  >
                    <option value="">Select Peshawar Area</option>
                    {areas.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Qualification
                  </label>
                  <input
                    type="text"
                    name="qualification"
                    value={doctorForm.qualification}
                    onChange={handleDoctorInput}
                    placeholder="MBBS, FCPS"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Experience (Years)
                  </label>
                  <input
                    type="number"
                    name="experience"
                    value={doctorForm.experience}
                    onChange={handleDoctorInput}
                    min="0"
                    placeholder="5"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Consultation Fee (Rs.)
                  </label>
                  <input
                    type="number"
                    name="consultation_fee"
                    value={doctorForm.consultation_fee}
                    onChange={handleDoctorInput}
                    min="0"
                    placeholder="1000"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Clinic Name
                  </label>
                  <input
                    type="text"
                    name="clinic_name"
                    value={doctorForm.clinic_name}
                    onChange={handleDoctorInput}
                    placeholder="Ahmad Medical Clinic"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Clinic Address
                  </label>
                  <input
                    type="text"
                    name="address"
                    value={doctorForm.address}
                    onChange={handleDoctorInput}
                    placeholder="Complete clinic address in Peshawar (e.g. Dabgari Gardens, Peshawar)"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-4 py-2.5 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Doctor Profile Image
                  </label>

                  <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50/70 p-4 sm:p-5">
                    <div className="flex flex-col items-center gap-4 sm:gap-5 md:flex-row">
                      {imagePreview ? (
                        <Image
                          src={imagePreview}
                          alt="Doctor preview"
                          width={112}
                          height={112}
                          unoptimized
                          className="h-28 w-28 rounded-2xl border-2 border-white object-cover shadow-sm shrink-0"
                        />
                      ) : (
                        <div className="flex h-28 w-28 items-center justify-center rounded-2xl bg-teal-50 border border-teal-200/60 text-3xl font-bold text-[#0F766E] shrink-0">
                          {doctorForm.name.charAt(0).toUpperCase() || "?"}
                        </div>
                      )}

                      <div className="w-full flex-1">
                        <input
                          id="doctor-profile-image"
                          type="file"
                          accept="image/jpeg,image/jpg,image/png,image/webp"
                          onChange={handleImageUpload}
                          disabled={uploadingImage || savingDoctor}
                          className="block w-full text-xs sm:text-sm text-slate-700 file:mr-3 file:rounded-xl file:border-0 file:bg-[#0F766E] file:px-4 file:py-2.5 file:font-bold file:text-white hover:file:bg-[#115E59] cursor-pointer"
                        />
                        <p className="mt-2 text-xs text-slate-500">
                          JPG, JPEG, PNG ya WEBP. Maximum 5 MB.
                        </p>
                        {uploadingImage && (
                          <p className="mt-1.5 text-xs font-semibold text-[#0F766E]">
                            Image upload ho rahi hai...
                          </p>
                        )}
                        {doctorForm.profile_image && !uploadingImage && (
                          <p className="mt-1.5 text-xs font-semibold text-emerald-700">
                            ✓ Profile image selected.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="md:col-span-2">
                  <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                    Doctor Bio
                  </label>
                  <textarea
                    name="bio"
                    value={doctorForm.bio}
                    onChange={handleDoctorInput}
                    rows={4}
                    placeholder="Doctor ke bare mein mukhtasar taaruf..."
                    className="w-full resize-y rounded-xl border border-slate-300 px-4 py-3 text-base sm:text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                  />
                </div>
              </div>

              {editingDoctorId === null && (
                <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800">
                  <strong>Note:</strong> Naya doctor pehle Pending hoga.
                  Information check karne ke baad aap usay Verify kar sakte hain.
                </div>
              )}

              <div className="mt-6 flex flex-col-reverse sm:flex-row justify-end gap-3">
                <button
                  type="button"
                  onClick={closeDoctorModal}
                  disabled={savingDoctor || uploadingImage}
                  className="w-full sm:w-auto min-h-[44px] rounded-xl border border-slate-300 px-5 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={savingDoctor || uploadingImage}
                  className="w-full sm:w-auto min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-md shadow-teal-700/20 transition disabled:cursor-not-allowed disabled:bg-teal-300 cursor-pointer"
                >
                  {uploadingImage
                    ? "Uploading Image..."
                    : savingDoctor
                    ? editingDoctorId !== null
                      ? "Saving Changes..."
                      : "Adding Doctor..."
                    : editingDoctorId !== null
                    ? "Save Changes"
                    : "Add Doctor"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl sm:rounded-3xl bg-white shadow-2xl overflow-hidden">
            <div className="border-b border-slate-100 p-4 sm:px-6 sm:py-5 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#1E293B]">
                  Pilot Account Password Reset
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Set a temporary password for {resetTarget.name} ({resetTarget.role}).
                </p>
              </div>
              <button
                type="button"
                onClick={closeResetPasswordModal}
                disabled={resettingPassword}
                className="w-9 h-9 flex items-center justify-center rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 text-lg font-bold cursor-pointer"
                aria-label="Close password reset modal"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleAdminResetPassword} className="p-4 sm:px-6 sm:py-5 space-y-4">
              {resetError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
                  {resetError}
                </div>
              )}

              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800 leading-relaxed">
                Existing login sessions for this user will be immediately signed out. Share the
                temporary password securely out-of-band and advise them to change it after sign-in.
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Temporary Password *
                </label>
                <input
                  type="password"
                  value={resetTempPassword}
                  onChange={(e) => setResetTempPassword(e.target.value)}
                  required
                  minLength={8}
                  placeholder="Minimum 8 characters"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Confirm Temporary Password *
                </label>
                <input
                  type="password"
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                  required
                  minLength={8}
                  placeholder="Re-enter temporary password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-[#1E293B] focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={closeResetPasswordModal}
                  disabled={resettingPassword}
                  className="w-full sm:w-auto min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-xs sm:text-sm font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resettingPassword}
                  className="w-full sm:w-auto min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-sm disabled:opacity-50 cursor-pointer"
                >
                  {resettingPassword ? "Resetting..." : "Set Temporary Password"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
