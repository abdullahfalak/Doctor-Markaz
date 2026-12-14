"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";

export type PatientProfileUser = {
  id: number;
  name: string;
  email?: string | null;
  phone: string;
  role: string;
  created_at?: string;
  date_of_birth?: string | null;
  gender?: string | null;
  address?: string | null;
};

type PatientProfileSectionProps = {
  initialUser: PatientProfileUser | null;
  onProfileUpdated: (updatedUser: PatientProfileUser, newToken?: string) => void;
  onUnauthorized: (reason?: string) => void;
};

function IconUserCircle({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M17.982 18.725A7.488 7.488 0 0012 15.75a7.488 7.488 0 00-5.982 2.975m11.963 0a9 9 0 10-11.963 0m11.963 0A8.966 8.966 0 0112 21a8.966 8.966 0 01-5.982-2.275M15 9.75a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

function IconLockClosed({ className = "w-5 h-5" }: { className?: string }) {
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

export function PatientProfileSection({
  initialUser,
  onProfileUpdated,
  onUnauthorized,
}: PatientProfileSectionProps) {
  const [name, setName] = useState(initialUser?.name || "");
  const [email, setEmail] = useState(initialUser?.email || "");
  const [phone, setPhone] = useState(initialUser?.phone || "");
  const [dateOfBirth, setDateOfBirth] = useState(initialUser?.date_of_birth || "");
  const [gender, setGender] = useState(initialUser?.gender || "");
  const [address, setAddress] = useState(initialUser?.address || "");
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [loadError, setLoadError] = useState("");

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

  const requestProfileData = useCallback(async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      return { unauthorized: true as const };
    }

    try {
      const res = await fetch(`${API_URL}/api/patient/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.status === 401) {
        return { unauthorized: true as const };
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          unauthorized: false as const,
          error: data.message || "Failed to load profile information.",
        };
      }

      return {
        unauthorized: false as const,
        error: "",
        profile: data.profile,
      };
    } catch {
      return {
        unauthorized: false as const,
        error: "Unable to connect to server to load your profile.",
      };
    }
  }, []);

  const applyLoadedProfile = useCallback(
    (p: PatientProfileUser & { date_of_birth?: string | null; gender?: string | null; address?: string | null }) => {
      const formattedDob = p.date_of_birth ? String(p.date_of_birth).slice(0, 10) : "";
      setName(p.name || "");
      setEmail(p.email || "");
      setPhone(p.phone || "");
      setDateOfBirth(formattedDob);
      setGender(p.gender || "");
      setAddress(p.address || "");
      onProfileUpdated(
        {
          id: p.id,
          name: p.name,
          email: p.email ?? null,
          phone: p.phone,
          role: p.role,
          created_at: p.created_at,
        },
        undefined
      );
    },
    [onProfileUpdated]
  );

  const fetchProfile = useCallback(async () => {
    setLoadingProfile(true);
    setLoadError("");
    const result = await requestProfileData();
    if (result.unauthorized) {
      setLoadingProfile(false);
      onUnauthorized();
      return;
    }
    if (result.error || !result.profile) {
      setLoadError(result.error || "Failed to load profile information.");
    } else {
      applyLoadedProfile(result.profile);
    }
    setLoadingProfile(false);
  }, [requestProfileData, applyLoadedProfile, onUnauthorized]);

  useEffect(() => {
    let active = true;
    void requestProfileData().then((result) => {
      if (!active) return;
      if (result.unauthorized) {
        setLoadingProfile(false);
        onUnauthorized();
        return;
      }
      if (result.error || !result.profile) {
        setLoadError(result.error || "Failed to load profile information.");
      } else {
        setLoadError("");
        applyLoadedProfile(result.profile);
      }
      setLoadingProfile(false);
    });
    return () => {
      active = false;
    };
  }, [requestProfileData, applyLoadedProfile, onUnauthorized]);

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProfileError("");
    setProfileSuccess("");

    const trimmedName = name.trim();
    const trimmedEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim().replace(/[\s()-]+/g, "");
    const trimmedDob = dateOfBirth.trim();
    const trimmedGender = gender.trim();
    const trimmedAddress = address.trim();

    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setProfileError("Full name must be between 2 and 100 characters.");
      return;
    }

    if (!/^(?:0092|\+92|92|0)3\d{9}$/.test(cleanPhone)) {
      setProfileError("Please enter a valid Pakistani mobile number (e.g. 03001234567 or +923001234567).");
      return;
    }

    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setProfileError("Please enter a valid email address or leave it empty.");
      return;
    }

    if (trimmedDob) {
      const todayPkt = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Karachi",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());

      if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDob) || trimmedDob < "1900-01-01" || trimmedDob > todayPkt) {
        setProfileError("Please enter a valid date of birth that is not in the future.");
        return;
      }
    }

    if (trimmedAddress.length > 500) {
      setProfileError("Address must be 500 characters or fewer.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setSavingProfile(true);
      const res = await fetch(`${API_URL}/api/patient/profile`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          phone: cleanPhone,
          date_of_birth: trimmedDob || null,
          gender: trimmedGender || null,
          address: trimmedAddress || null,
        }),
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setProfileError(data.message || "Could not update profile.");
        return;
      }

      const savedProfile = data.profile || data.user;
      setName(savedProfile.name || "");
      setEmail(savedProfile.email || "");
      setPhone(savedProfile.phone || "");
      setDateOfBirth(
        savedProfile.date_of_birth ? String(savedProfile.date_of_birth).slice(0, 10) : ""
      );
      setGender(savedProfile.gender || "");
      setAddress(savedProfile.address || "");
      onProfileUpdated(data.user, data.token);
      setProfileSuccess(data.message || "Profile updated successfully.");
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
      const res = await fetch(`${API_URL}/api/patient/password`, {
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
        setPasswordError(data.message || "Failed to update password.");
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
      setPasswordError("Unable to connect to server. Please try again.");
    } finally {
      setSavingPassword(false);
    }
  };

  if (loadingProfile) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6">
        {[1, 2].map((card) => (
          <div key={card} className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs animate-pulse space-y-4">
            <div className="h-6 w-44 bg-slate-200 rounded" />
            <div className="h-11 w-full bg-slate-100 rounded-xl" />
            <div className="h-11 w-full bg-slate-100 rounded-xl" />
            <div className="h-11 w-full bg-slate-100 rounded-xl" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {loadError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm font-semibold text-rose-700 flex flex-wrap items-center justify-between gap-3">
          <span>⚠️ {loadError}</span>
          <button
            type="button"
            onClick={fetchProfile}
            className="rounded-xl border border-rose-300 bg-white px-3.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6">
        {/* Personal Information Card */}
        <section
          aria-labelledby="patient-profile-heading"
          className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs"
        >
          <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
            <div className="h-10 w-10 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center shrink-0">
              <IconUserCircle className="w-5 h-5" />
            </div>
            <div>
              <h2 id="patient-profile-heading" className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                Personal Information
              </h2>
              <p className="text-xs text-slate-500">
                Keep your name, email, and mobile contact details up to date.
              </p>
            </div>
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

            <div>
              <label htmlFor="profile-name" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Full Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="profile-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                minLength={2}
                maxLength={100}
                required
                placeholder="Enter your full name"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="profile-email" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Email Address
                </label>
                <span className="text-[10px] font-medium text-slate-400">Optional</span>
              </div>
              <input
                id="profile-email"
                type="email"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={150}
                placeholder="name@example.com"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
              />
            </div>

            <div>
              <label htmlFor="profile-phone" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Phone Number <span className="text-rose-500">*</span>
              </label>
              <input
                id="profile-phone"
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                maxLength={20}
                required
                placeholder="03001234567"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Used to sign in to your Doctor Markaz account. Supports 03XXXXXXXXX or +923XXXXXXXXX.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="profile-dob" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Date of Birth
                  </label>
                  <span className="text-[10px] font-medium text-slate-400">Optional</span>
                </div>
                <input
                  id="profile-dob"
                  type="date"
                  min="1900-01-01"
                  max={new Intl.DateTimeFormat("en-CA", {
                    timeZone: "Asia/Karachi",
                    year: "numeric",
                    month: "2-digit",
                    day: "2-digit",
                  }).format(new Date())}
                  value={dateOfBirth}
                  onChange={(e) => setDateOfBirth(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="profile-gender" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Gender
                  </label>
                  <span className="text-[10px] font-medium text-slate-400">Optional</span>
                </div>
                <select
                  id="profile-gender"
                  value={gender}
                  onChange={(e) => setGender(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                >
                  <option value="">Select gender</option>
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="other">Other</option>
                  <option value="prefer_not_to_say">Prefer not to say</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="profile-address" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Address
                </label>
                <span className="text-[10px] font-medium text-slate-400">Optional</span>
              </div>
              <textarea
                id="profile-address"
                rows={2}
                maxLength={500}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Enter your residential address (e.g. Phase 2, Hayatabad, Peshawar)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10 resize-y"
              />
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingProfile}
                className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm transition active:scale-95 disabled:opacity-55 cursor-pointer"
              >
                {savingProfile ? "Saving Changes..." : "Save Profile Changes"}
              </button>
            </div>
          </form>
        </section>

        {/* Security / Password Change Card */}
        <section
          aria-labelledby="patient-password-heading"
          className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-7 shadow-2xs"
        >
          <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
            <div className="h-10 w-10 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center shrink-0">
              <IconLockClosed className="w-5 h-5" />
            </div>
            <div>
              <h2 id="patient-password-heading" className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                Change Password
              </h2>
              <p className="text-xs text-slate-500">
                Verify your current password before setting a new password.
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
              <label htmlFor="current-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Current Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="current-password"
                  type={showCurrent ? "text" : "password"}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  placeholder="Enter current password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 pr-12 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((prev) => !prev)}
                  aria-label={showCurrent ? "Hide current password" : "Show current password"}
                  className="absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showCurrent ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="new-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  New Password <span className="text-rose-500">*</span>
                </label>
                <span className="text-[10px] font-medium text-slate-400">Min 6 characters</span>
              </div>
              <div className="relative">
                <input
                  id="new-password"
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
                  onClick={() => setShowNew((prev) => !prev)}
                  aria-label={showNew ? "Hide new password" : "Show new password"}
                  className="absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showNew ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="confirm-new-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                Confirm New Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="confirm-new-password"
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
                  onClick={() => setShowConfirm((prev) => !prev)}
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
