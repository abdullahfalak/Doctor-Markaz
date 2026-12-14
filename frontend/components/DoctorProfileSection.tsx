"use client";

import { ChangeEvent, FormEvent, useCallback, useEffect, useState } from "react";
import { API_URL, getImageUrl } from "@/lib/api";

export type DoctorProfileData = {
  id: number;
  user_id: number;
  name: string;
  email?: string | null;
  phone: string;
  role: string;
  specialization_id: number | null;
  specialization?: string | null;
  area_id: number | null;
  area?: string | null;
  qualification: string | null;
  experience: number;
  consultation_fee: string | number;
  clinic_name: string | null;
  address: string | null;
  bio: string | null;
  profile_image: string | null;
  is_verified: boolean;
  verification_status?: string | null;
  supports_video?: boolean;
  video_feature_enabled?: boolean;
  video_provider?: string;
  video_has_turn?: boolean;
  video_notice?: string;
  created_at?: string;
};

type LookupOption = {
  id: number;
  name: string;
};

type DoctorProfileSectionProps = {
  onProfileUpdated: (updatedName: string, newToken?: string) => void;
  onUnauthorized: (reason?: string) => void;
  onGoToSchedule: () => void;
};

function IconShieldCheck({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
    </svg>
  );
}

function IconCamera({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z" />
    </svg>
  );
}

function IconCalendar({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
    </svg>
  );
}

function IconLock({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
    </svg>
  );
}

function IconEye({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

function IconEyeOff({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
    </svg>
  );
}

export function DoctorProfileSection({
  onProfileUpdated,
  onUnauthorized,
  onGoToSchedule,
}: DoctorProfileSectionProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [specializations, setSpecializations] = useState<LookupOption[]>([]);
  const [areas, setAreas] = useState<LookupOption[]>([]);

  const [profile, setProfile] = useState<DoctorProfileData | null>(null);
  const [isVerified, setIsVerified] = useState(false);
  const [verificationStatus, setVerificationStatus] = useState<string>("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");

  const [name, setName] = useState("");
  const [specializationId, setSpecializationId] = useState("");
  const [areaId, setAreaId] = useState("");
  const [qualification, setQualification] = useState("");
  const [experience, setExperience] = useState("0");
  const [consultationFee, setConsultationFee] = useState("0");
  const [clinicName, setClinicName] = useState("");
  const [address, setAddress] = useState("");
  const [bio, setBio] = useState("");
  const [profileImage, setProfileImage] = useState<string | null>(null);
  const [supportsVideo, setSupportsVideo] = useState(false);
  const [videoFeatureEnabled, setVideoFeatureEnabled] = useState(false);
  const [videoHasTurn, setVideoHasTurn] = useState(false);
  const [videoNotice, setVideoNotice] = useState("");

  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadSuccess, setUploadSuccess] = useState("");

  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileSuccess, setProfileSuccess] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordSuccess, setPasswordSuccess] = useState("");

  const loadData = useCallback(async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setLoading(true);
      setLoadError("");

      const [profRes, specsRes, areasRes] = await Promise.all([
        fetch(`${API_URL}/api/doctor/profile`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch(`${API_URL}/api/public/specializations`),
        fetch(`${API_URL}/api/public/areas`),
      ]);

      if (profRes.status === 401) {
        onUnauthorized();
        return;
      }

      const profData = await profRes.json();
      if (!profRes.ok || !profData.success || !profData.profile) {
        setProfile(null);
        setLoadError(profData.message || "Failed to load doctor profile.");
        return;
      }

      if (specsRes.ok) {
        const sData = await specsRes.json();
        setSpecializations(sData.specializations || []);
      }

      if (areasRes.ok) {
        const aData = await areasRes.json();
        setAreas(aData.areas || []);
      }

      const p: DoctorProfileData = profData.profile;
      setProfile(p);
      setName(p.name || "");
      setEmail(p.email || "");
      setPhone(p.phone || "");
      setIsVerified(Boolean(p.is_verified));
      setVerificationStatus(p.verification_status || "");
      setSpecializationId(p.specialization_id ? String(p.specialization_id) : "");
      setAreaId(p.area_id ? String(p.area_id) : "");
      setQualification(p.qualification || "");
      setExperience(String(p.experience ?? 0));
      setConsultationFee(String(p.consultation_fee ?? 0));
      setClinicName(p.clinic_name || "");
      setAddress(p.address || "");
      setBio(p.bio || "");
      setProfileImage(p.profile_image || null);
      setSupportsVideo(Boolean(p.supports_video));
      setVideoFeatureEnabled(Boolean(p.video_feature_enabled));
      setVideoHasTurn(Boolean(p.video_has_turn));
      setVideoNotice(p.video_notice || "");
    } catch {
      setProfile(null);
      setLoadError("Unable to connect to server to load your profile.");
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void loadData();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadData]);

  const handleImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploadError("");
    setUploadSuccess("");

    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setUploadError("Only JPG, PNG, or WEBP images are allowed.");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setUploadError("Image size must be 5 MB or less.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setUploadingImage(true);
      const formData = new FormData();
      formData.append("image", file);

      const res = await fetch(`${API_URL}/api/doctor/upload-image`, {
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
        setUploadError(data.message || "Image upload failed.");
        return;
      }

      setProfileImage(data.imageUrl);
      setUploadSuccess("Photo uploaded! Click Save Profile Changes below to publish it.");
    } catch {
      setUploadError("Unable to upload image right now.");
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProfileError("");
    setProfileSuccess("");

    if (name.trim().length < 2) {
      setProfileError("Full name must be at least 2 characters.");
      return;
    }
    if (!specializationId || !areaId) {
      setProfileError("Please select both a specialization and a practice area.");
      return;
    }

    const parsedFee = consultationFee === "" ? 0 : Number(consultationFee);
    if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
      setProfileError("Consultation fee must be between Rs. 0 and Rs. 1,000,000.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setSavingProfile(true);
      const res = await fetch(`${API_URL}/api/doctor/profile`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: name.trim(),
          specialization_id: Number(specializationId),
          area_id: Number(areaId),
          qualification: qualification.trim(),
          experience: experience === "" ? 0 : Number(experience),
          consultation_fee: consultationFee === "" ? 0 : Number(consultationFee),
          clinic_name: clinicName.trim(),
          address: address.trim(),
          bio: bio.trim(),
          profile_image: profileImage,
          supports_video: supportsVideo,
        }),
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setProfileError(data.message || "Failed to update profile.");
        return;
      }

      const updated: DoctorProfileData = data.profile;
      setProfile(updated);
      setName(updated.name || "");
      setIsVerified(Boolean(updated.is_verified));
      setVerificationStatus(updated.verification_status || "");
      setProfileImage(updated.profile_image || null);
      setSupportsVideo(Boolean(updated.supports_video));
      setVideoFeatureEnabled(Boolean(updated.video_feature_enabled));
      setVideoHasTurn(Boolean(updated.video_has_turn));
      setVideoNotice(updated.video_notice || "");
      onProfileUpdated(updated.name, data.token);
      setUploadSuccess("");
      setProfileSuccess(data.message || "Doctor profile updated successfully.");
    } catch {
      setProfileError("Unable to connect to server. Please try again.");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPasswordError("");
    setPasswordSuccess("");

    if (!currentPassword) {
      setPasswordError("Please enter your current password.");
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError("New password must be at least 6 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError("New password must be different from your current password.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setSavingPassword(true);
      const res = await fetch(`${API_URL}/api/doctor/password`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setPasswordError(data.message || "Failed to change password.");
        return;
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");

      if (data.session_revoked) {
        localStorage.removeItem("doctorMarkazToken");
        localStorage.removeItem("doctorMarkazUser");
        setPasswordSuccess(
          data.message || "Password updated successfully. Redirecting to login..."
        );
        onUnauthorized("password_changed");
        return;
      }

      setPasswordSuccess(data.message || "Password updated successfully.");
    } catch {
      setPasswordError("Unable to connect to server.");
    } finally {
      setSavingPassword(false);
    }
  };

  const resolvedImageUrl = getImageUrl(profileImage);
  const initials = name
    .replace(/^Dr\.?\s*/i, "")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("") || "DR";

  if (loading) {
    return (
      <div className="space-y-5">
        <div className="rounded-3xl border border-slate-200/80 bg-white p-6 sm:p-8 shadow-2xs animate-pulse space-y-4">
          <div className="flex items-center gap-4">
            <div className="h-20 w-20 rounded-2xl bg-slate-200" />
            <div className="space-y-2 flex-1">
              <div className="h-5 w-48 bg-slate-200 rounded" />
              <div className="h-4 w-32 bg-slate-100 rounded" />
            </div>
          </div>
          <div className="h-11 w-full bg-slate-100 rounded-xl" />
          <div className="h-11 w-full bg-slate-100 rounded-xl" />
        </div>
      </div>
    );
  }

  const isApprovedVerified =
    Boolean(isVerified) && (!verificationStatus || verificationStatus === "approved");

  const verificationBadgeLabel = isApprovedVerified
    ? "PMDC Verified"
    : verificationStatus === "under_review"
      ? "Under Admin Review"
      : verificationStatus === "resubmission_required"
        ? "Resubmission Required"
        : verificationStatus === "rejected"
          ? "Verification Rejected"
          : verificationStatus === "suspended"
            ? "Verification Suspended"
            : "Pending PMDC Verification";

  if (!loading && loadError && !profile) {
    return (
      <div className="rounded-2xl sm:rounded-3xl border border-rose-200 bg-rose-50 p-6 sm:p-8 shadow-2xs space-y-4">
        <div className="space-y-1.5">
          <h2 className="text-base sm:text-lg font-extrabold text-rose-900">
            Unable to Load Doctor Profile
          </h2>
          <p className="text-xs sm:text-sm font-semibold text-rose-700">{loadError}</p>
          <p className="text-xs text-rose-700/80">
            Please retry or sign out and log back in to refresh your doctor session.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={loadData}
            className="min-h-[44px] rounded-xl border border-rose-300 bg-white px-4 py-2 text-xs sm:text-sm font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={() => onUnauthorized()}
            className="min-h-[44px] rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs sm:text-sm font-bold text-white cursor-pointer"
          >
            Sign In Again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {loadError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm font-semibold text-rose-700 flex flex-wrap items-center justify-between gap-3">
          <span>⚠️ {loadError}</span>
          <button
            type="button"
            onClick={loadData}
            className="rounded-xl border border-rose-300 bg-white px-3.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Profile Header, Avatar Upload & Read-Only Verification Card */}
      <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 min-w-0">
            <div className="h-20 w-20 sm:h-24 sm:w-24 rounded-2xl overflow-hidden bg-gradient-to-br from-teal-50 to-teal-100 border border-teal-200/80 flex items-center justify-center shrink-0">
              {resolvedImageUrl ? (
                <img src={resolvedImageUrl} alt={name || "Doctor profile"} className="h-full w-full object-cover" />
              ) : (
                <span className="text-2xl font-extrabold text-[#0F766E]">{initials}</span>
              )}
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-xl font-extrabold text-[#1E293B] break-words">
                  {name ? `Dr. ${name.replace(/^Dr\.?\s+/i, "")}` : "Doctor Profile"}
                </h2>
                {isApprovedVerified ? (
                  <span
                    data-testid="pmdc-status-badge"
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700"
                  >
                    <IconShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{verificationBadgeLabel}</span>
                  </span>
                ) : (
                  <span
                    data-testid="pmdc-status-badge"
                    className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[11px] font-bold text-amber-800"
                  >
                    <span>{verificationBadgeLabel}</span>
                  </span>
                )}
              </div>

              <p className="text-xs text-slate-500 break-words">
                Phone: <strong className="text-slate-700">{phone}</strong>
                {email ? (
                  <>
                    {" "}• Email: <strong className="text-slate-700">{email}</strong>
                  </>
                ) : null}
              </p>

              <p className="text-[11px] text-slate-400">
                Verification status is managed by Doctor Markaz administrators and is read-only.
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
            <label className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-teal-200 bg-teal-50/70 hover:bg-teal-100 px-4 py-2.5 text-xs sm:text-sm font-bold text-[#0F766E] transition cursor-pointer">
              <IconCamera className="w-4 h-4 shrink-0" />
              <span>{uploadingImage ? "Uploading..." : "Upload Photo"}</span>
              <input
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                disabled={uploadingImage}
                onChange={handleImageUpload}
                className="sr-only"
              />
            </label>

            <button
              type="button"
              onClick={onGoToSchedule}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] hover:text-[#0F766E] px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer"
            >
              <IconCalendar className="w-4 h-4 shrink-0 text-[#0F766E]" />
              <span>Manage Schedule</span>
            </button>
          </div>
        </div>

        {uploadError && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-800 break-words">
            ⚠️ {uploadError}
          </div>
        )}
        {uploadSuccess && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800 break-words">
            ✓ {uploadSuccess}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-6 items-start">
        {/* Professional & Clinic Profile Form */}
        <section
          aria-labelledby="doctor-profile-form-heading"
          className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs"
        >
          <div className="pb-4 border-b border-slate-100">
            <h3 id="doctor-profile-form-heading" className="text-base sm:text-lg font-extrabold text-[#1E293B]">
              Clinical &amp; Practice Profile
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Information saved here appears on your public Doctor Markaz profile and booking pages.
            </p>
          </div>

          <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
            {profileError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-semibold text-rose-700 break-words">
                ⚠️ {profileError}
              </div>
            )}

            {profileSuccess && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800 break-words">
                ✓ {profileSuccess}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="doc-profile-name" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Full Name <span className="text-rose-500">*</span>
                </label>
                <input
                  id="doc-profile-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  minLength={2}
                  maxLength={100}
                  required
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div>
                <label htmlFor="doc-profile-spec" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Specialization <span className="text-rose-500">*</span>
                </label>
                <select
                  id="doc-profile-spec"
                  value={specializationId}
                  onChange={(e) => setSpecializationId(e.target.value)}
                  required
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                >
                  <option value="">Select specialization</option>
                  {specializations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="doc-profile-area" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Peshawar Practice Area <span className="text-rose-500">*</span>
                </label>
                <select
                  id="doc-profile-area"
                  value={areaId}
                  onChange={(e) => setAreaId(e.target.value)}
                  required
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                >
                  <option value="">Select Peshawar area</option>
                  {areas.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="doc-profile-qualification" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Qualification
                </label>
                <input
                  id="doc-profile-qualification"
                  type="text"
                  value={qualification}
                  onChange={(e) => setQualification(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. MBBS, FCPS (Medicine)"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div>
                <label htmlFor="doc-profile-experience" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Experience (Years)
                </label>
                <input
                  id="doc-profile-experience"
                  type="number"
                  min={0}
                  max={80}
                  value={experience}
                  onChange={(e) => setExperience(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div>
                <label htmlFor="doc-profile-fee" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Consultation Fee (PKR)
                </label>
                <input
                  id="doc-profile-fee"
                  type="number"
                  min={0}
                  max={1000000}
                  step="50"
                  value={consultationFee}
                  onChange={(e) => setConsultationFee(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="doc-profile-clinic" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Clinic Name
                </label>
                <input
                  id="doc-profile-clinic"
                  type="text"
                  value={clinicName}
                  onChange={(e) => setClinicName(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. Peshawar Medical Center"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="doc-profile-address" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                  Clinic Address
                </label>
                <input
                  id="doc-profile-address"
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  maxLength={1000}
                  placeholder="Full clinic street/sector address in Peshawar"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div className="sm:col-span-2">
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="doc-profile-bio" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Professional Bio
                  </label>
                  <span className="text-[10px] text-slate-400">{bio.length} / 2000</span>
                </div>
                <textarea
                  id="doc-profile-bio"
                  rows={4}
                  maxLength={2000}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Summarize your medical background, clinical focus, and languages spoken..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10 resize-none"
                />
              </div>

              {/* Online Video Consultations Availability Toggle */}
              <div className="sm:col-span-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        htmlFor="doc-supports-video"
                        className="text-sm font-bold text-[#1E293B] cursor-pointer"
                      >
                        Accept Online Video Consultations
                      </label>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${supportsVideo
                          ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                          : "bg-slate-100 border-slate-200 text-slate-600"
                          }`}
                      >
                        {supportsVideo ? "ON" : "OFF"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Allow patients to book Online Video Consultations inside Doctor Markaz alongside regular In-Person clinic visits.
                    </p>
                  </div>

                  <button
                    id="doc-supports-video"
                    type="button"
                    role="switch"
                    aria-checked={supportsVideo}
                    disabled={!isApprovedVerified || (!videoFeatureEnabled && !supportsVideo)}
                    onClick={() => setSupportsVideo((prev) => !prev)}
                    className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${supportsVideo
                      ? "bg-[#0F766E] border-[#0F766E]"
                      : "bg-slate-200 border-slate-300"
                      }`}
                  >
                    <span className="sr-only">Toggle Accept Online Video Consultations</span>
                    <span
                      className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition ${supportsVideo ? "translate-x-7" : "translate-x-1"
                        }`}
                    />
                  </button>
                </div>

                {!isApprovedVerified && (
                  <p className="mt-2.5 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    Only PMDC-verified doctors can enable Online Video Consultations.
                  </p>
                )}

                {isApprovedVerified && !videoFeatureEnabled && (
                  <p className="mt-2.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-xl px-3 py-2">
                    Online Video Consultations are currently disabled on this deployment configuration.
                  </p>
                )}

                {supportsVideo && videoFeatureEnabled && (
                  <p
                    data-testid="doctor-profile-video-notice"
                    className={`mt-2.5 text-[11px] font-medium rounded-xl px-3 py-2 leading-relaxed border ${videoHasTurn
                      ? "text-teal-900 bg-teal-50 border-teal-200"
                      : "text-amber-900 bg-amber-50 border-amber-200"
                      }`}
                  >
                    {videoNotice ||
                      "Native WebRTC P2P mode (public STUN only): TURN relay credentials are not configured in this environment. Calls on strict symmetric NATs, hospital firewalls, or carrier CGNAT may fail to connect without an external TURN server."}
                  </p>
                )}
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingProfile}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm transition active:scale-95 disabled:opacity-55 cursor-pointer"
              >
                {savingProfile ? "Saving Profile..." : "Save Profile Changes"}
              </button>
            </div>
          </form>
        </section>

        {/* Change Password Card */}
        <section
          aria-labelledby="doctor-password-heading"
          className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs"
        >
          <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
            <div className="h-10 w-10 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center shrink-0">
              <IconLock className="w-5 h-5" />
            </div>
            <div>
              <h3 id="doctor-password-heading" className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                Change Password
              </h3>
              <p className="text-xs text-slate-500">
                Verify your current password to update credentials.
              </p>
            </div>
          </div>

          <form onSubmit={handleChangePassword} className="mt-5 space-y-4">
            {passwordError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-semibold text-rose-700 break-words">
                ⚠️ {passwordError}
              </div>
            )}

            {passwordSuccess && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800 break-words">
                ✓ {passwordSuccess}
              </div>
            )}

            <div>
              <label htmlFor="doc-current-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Current Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="doc-current-password"
                  type={showCurrent ? "text" : "password"}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  placeholder="Enter current password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 pr-12 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((p) => !p)}
                  aria-label={showCurrent ? "Hide current password" : "Show current password"}
                  className="absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showCurrent ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="doc-new-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  New Password <span className="text-rose-500">*</span>
                </label>
                <span className="text-[10px] font-medium text-slate-400">Min 6 chars</span>
              </div>
              <div className="relative">
                <input
                  id="doc-new-password"
                  type={showNew ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={6}
                  maxLength={128}
                  required
                  placeholder="Create new password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 pr-12 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
                <button
                  type="button"
                  onClick={() => setShowNew((p) => !p)}
                  aria-label={showNew ? "Hide new password" : "Show new password"}
                  className="absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showNew ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="doc-confirm-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Confirm New Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="doc-confirm-password"
                  type={showConfirm ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  minLength={6}
                  maxLength={128}
                  required
                  placeholder="Re-enter new password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 pr-12 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((p) => !p)}
                  aria-label={showConfirm ? "Hide confirmation password" : "Show confirmation password"}
                  className="absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showConfirm ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingPassword}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#0F766E] bg-white hover:bg-teal-50 px-6 py-2.5 text-xs sm:text-sm font-bold text-[#0F766E] transition active:scale-95 disabled:opacity-55 cursor-pointer"
              >
                {savingPassword ? "Updating Password..." : "Update Password"}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
