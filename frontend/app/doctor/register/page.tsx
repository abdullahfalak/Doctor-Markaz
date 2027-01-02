"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { API_URL } from "@/lib/api";

type LookupOption = {
  id: number;
  name: string;
};

function IconCrossMed({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
    </svg>
  );
}

function IconShieldCheck({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
    </svg>
  );
}

function IconAlertTriangle({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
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

export default function DoctorRegisterPage() {
  const router = useRouter();

  const [specializations, setSpecializations] = useState<LookupOption[]>([]);
  const [areas, setAreas] = useState<LookupOption[]>([]);
  const [loadingLookups, setLoadingLookups] = useState(true);
  const [lookupError, setLookupError] = useState("");

  // Account fields
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // PMDC fields
  const [pmdcNumber, setPmdcNumber] = useState("");
  const [pmdcIssueDate, setPmdcIssueDate] = useState("");
  const [pmdcExpiryDate, setPmdcExpiryDate] = useState("");

  // Practice fields
  const [specializationId, setSpecializationId] = useState("");
  const [areaId, setAreaId] = useState("");
  const [qualification, setQualification] = useState("");
  const [experience, setExperience] = useState("0");
  const [consultationFee, setConsultationFee] = useState("1500");
  const [clinicName, setClinicName] = useState("");
  const [address, setAddress] = useState("");
  const [bio, setBio] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const runLookupRequest = useCallback(async () => {
    try {
      const [specRes, areaRes] = await Promise.all([
        fetch(`${API_URL}/api/public/specializations`),
        fetch(`${API_URL}/api/public/areas`),
      ]);
      const specData = await specRes.json();
      const areaData = await areaRes.json();
      if (!specRes.ok || !areaRes.ok) {
        return {
          error: "Unable to load specializations or practice areas.",
          specializations: [] as LookupOption[],
          areas: [] as LookupOption[],
        };
      }
      return {
        error: "",
        specializations: (specData.specializations || []) as LookupOption[],
        areas: (areaData.areas || []) as LookupOption[],
      };
    } catch {
      return {
        error: "Unable to connect to Doctor Markaz server.",
        specializations: [] as LookupOption[],
        areas: [] as LookupOption[],
      };
    }
  }, []);

  const fetchLookups = useCallback(async () => {
    setLoadingLookups(true);
    setLookupError("");
    const result = await runLookupRequest();
    setLookupError(result.error);
    if (!result.error) {
      setSpecializations(result.specializations);
      setAreas(result.areas);
    }
    setLoadingLookups(false);
  }, [runLookupRequest]);

  useEffect(() => {
    let active = true;
    void runLookupRequest().then((result) => {
      if (!active) return;
      setLookupError(result.error);
      if (!result.error) {
        setSpecializations(result.specializations);
        setAreas(result.areas);
      }
      setLoadingLookups(false);
    });
    return () => {
      active = false;
    };
  }, [runLookupRequest]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");

    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setError("Full name must be between 2 and 100 characters.");
      return;
    }

    const compactPhone = phone.trim().replace(/[\s()-]+/g, "");
    if (!/^(?:0092|\+92|92|0)3\d{9}$/.test(compactPhone)) {
      setError("Please enter a valid Pakistani mobile number (e.g. 03001234567 or +923001234567).");
      return;
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setError("Please enter a valid email address or leave it blank.");
      return;
    }

    if (password.trim().length === 0 || password.length < 6 || password.length > 128) {
      setError("Password must be between 6 and 128 characters.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Password and confirmation password do not match.");
      return;
    }

    const cleanPmdc = pmdcNumber.trim().replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9\-\/]{2,30}[A-Z0-9]$/.test(cleanPmdc)) {
      setError("Please enter a valid PMDC registration number (e.g. 12345-P).");
      return;
    }

    if (!specializationId || !areaId) {
      setError("Please select your medical specialization and service area.");
      return;
    }

    if (qualification.trim().length < 2) {
      setError("Medical qualification is required (e.g. MBBS, FCPS).");
      return;
    }

    if (clinicName.trim().length < 2 || address.trim().length < 5) {
      setError("Please enter your clinic/hospital name and complete practice address.");
      return;
    }

    const parsedFee = consultationFee === "" ? 0 : Number(consultationFee);
    if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
      setError("Consultation fee must be between Rs. 0 and Rs. 1,000,000.");
      return;
    }

    try {
      setSubmitting(true);
      const res = await fetch(`${API_URL}/api/auth/doctor/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          phone: phone.trim(),
          ...(trimmedEmail ? { email: trimmedEmail } : {}),
          password,
          pmdc_number: cleanPmdc,
          ...(pmdcIssueDate ? { pmdc_issue_date: pmdcIssueDate } : {}),
          ...(pmdcExpiryDate ? { pmdc_expiry_date: pmdcExpiryDate } : {}),
          specialization_id: Number(specializationId),
          area_id: Number(areaId),
          qualification: qualification.trim(),
          experience: experience === "" ? 0 : Number(experience),
          consultation_fee: consultationFee === "" ? 0 : Number(consultationFee),
          clinic_name: clinicName.trim(),
          address: address.trim(),
          ...(bio.trim() ? { bio: bio.trim() } : {}),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message || "Doctor registration failed. Please check your details.");
        return;
      }

      localStorage.setItem("doctorMarkazToken", data.token);
      localStorage.setItem("doctorMarkazUser", JSON.stringify(data.user));
      router.push("/doctor-dashboard?tab=verification");
    } catch {
      setError("Unable to reach Doctor Markaz server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased py-8 sm:py-12 px-4 sm:px-6">
      <div className="mx-auto max-w-3xl">
        {/* Header */}
        <div className="text-center mb-6 sm:mb-8">
          <Link href="/" className="inline-flex items-center gap-2.5 group">
            <div className="h-11 w-11 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-md shadow-teal-700/20">
              <IconCrossMed className="w-6 h-6" />
            </div>
            <div className="text-left">
              <span className="text-2xl font-extrabold text-[#1E293B] tracking-tight block leading-none">
                Doctor <span className="text-[#0F766E]">Markaz</span>
              </span>
              <span className="text-[10px] font-bold text-teal-700 uppercase tracking-widest block mt-1">
                Peshawar Practitioner Onboarding
              </span>
            </div>
          </Link>

          <h1 className="mt-5 text-2xl sm:text-3xl font-extrabold text-[#1E293B] tracking-tight">
            Register Your Medical Practice in Peshawar
          </h1>
          <p className="mt-1.5 text-xs sm:text-sm text-slate-500 max-w-xl mx-auto">
            Create your Peshawar doctor account and submit your PMDC registration details. After signup, upload your PMDC certificate for administrator review.
          </p>
        </div>

        {/* Verification Notice Banner */}
        <div className="mb-6 rounded-2xl border border-teal-200 bg-teal-50/70 p-4 text-xs sm:text-sm text-[#115E59] flex items-start gap-3">
          <IconShieldCheck className="w-5 h-5 text-[#0F766E] shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Manual PMDC Verification Required</p>
            <p className="mt-0.5 text-xs text-teal-800/90 leading-relaxed">
              Submitting a PMDC number does not auto-verify your profile. New accounts start as <strong>Pending Verification</strong> and are hidden from patient search until an administrator verifies your certificate against official PMDC records.
            </p>
          </div>
        </div>

        {lookupError && (
          <div className="mb-6 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm font-semibold text-rose-700 flex flex-wrap items-center justify-between gap-3">
            <span>⚠️ {lookupError}</span>
            <button
              type="button"
              onClick={() => void fetchLookups()}
              className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/80 shadow-xl shadow-slate-200/50 p-5 sm:p-8">
          {error && (
            <div className="mb-6 rounded-2xl bg-rose-50 border border-rose-200 p-4 text-xs font-semibold text-rose-700 flex items-start gap-2.5 break-words">
              <IconAlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{error}</div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Section 1: Account Credentials */}
            <fieldset className="space-y-4">
              <legend className="text-sm font-extrabold text-[#1E293B] border-b border-slate-100 pb-2 w-full">
                1. Doctor Account Details
              </legend>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="doc-reg-name" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Full Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Ayesha Tariq"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div>
                  <label htmlFor="doc-reg-phone" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Mobile Number <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-phone"
                    type="tel"
                    inputMode="tel"
                    required
                    maxLength={20}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="03001234567 or +923001234567"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="doc-reg-email" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Email Address
                    </label>
                    <span className="text-[10px] text-slate-400">Optional</span>
                  </div>
                  <input
                    id="doc-reg-email"
                    type="email"
                    inputMode="email"
                    maxLength={150}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="doctor@example.com"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div>
                  <label htmlFor="doc-reg-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Password <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="doc-reg-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      required
                      minLength={6}
                      maxLength={128}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Min 6 characters"
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 pr-11 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-0 w-11 flex items-center justify-center text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showPassword ? <IconEyeOff /> : <IconEye />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="doc-reg-confirm-password" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Confirm Password <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-confirm-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    minLength={6}
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>
              </div>
            </fieldset>

            {/* Section 2: PMDC Registration */}
            <fieldset className="space-y-4">
              <legend className="text-sm font-extrabold text-[#1E293B] border-b border-slate-100 pb-2 w-full">
                2. PMDC Registration Details
              </legend>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="doc-reg-pmdc" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    PMDC Registration # <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-pmdc"
                    type="text"
                    required
                    maxLength={32}
                    value={pmdcNumber}
                    onChange={(e) => setPmdcNumber(e.target.value)}
                    placeholder="e.g. 12345-P"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm uppercase text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="doc-reg-issue" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Issue Date
                    </label>
                    <span className="text-[10px] text-slate-400">Optional</span>
                  </div>
                  <input
                    id="doc-reg-issue"
                    type="date"
                    min="1950-01-01"
                    value={pmdcIssueDate}
                    onChange={(e) => setPmdcIssueDate(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="doc-reg-expiry" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Expiry Date
                    </label>
                    <span className="text-[10px] text-slate-400">Optional</span>
                  </div>
                  <input
                    id="doc-reg-expiry"
                    type="date"
                    min="1950-01-01"
                    value={pmdcExpiryDate}
                    onChange={(e) => setPmdcExpiryDate(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>
              </div>
            </fieldset>

            {/* Section 3: Qualification & Clinic Info */}
            <fieldset className="space-y-4">
              <legend className="text-sm font-extrabold text-[#1E293B] border-b border-slate-100 pb-2 w-full">
                3. Qualification & Primary Clinic
              </legend>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="doc-reg-spec" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Specialization <span className="text-rose-500">*</span>
                  </label>
                  <select
                    id="doc-reg-spec"
                    required
                    disabled={loadingLookups}
                    value={specializationId}
                    onChange={(e) => setSpecializationId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  >
                    <option value="">
                      {loadingLookups ? "Loading specializations..." : "Select specialization"}
                    </option>
                    {specializations.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="doc-reg-area" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Peshawar Locality / Area <span className="text-rose-500">*</span>
                  </label>
                  <select
                    id="doc-reg-area"
                    required
                    disabled={loadingLookups}
                    value={areaId}
                    onChange={(e) => setAreaId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  >
                    <option value="">
                      {loadingLookups ? "Loading Peshawar areas..." : "Select Peshawar area"}
                    </option>
                    {areas.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="doc-reg-qual" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Medical Qualification <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-qual"
                    type="text"
                    required
                    maxLength={200}
                    value={qualification}
                    onChange={(e) => setQualification(e.target.value)}
                    placeholder="e.g. MBBS, FCPS (Medicine)"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="doc-reg-exp" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                      Experience (Yrs)
                    </label>
                    <input
                      id="doc-reg-exp"
                      type="number"
                      min={0}
                      max={80}
                      value={experience}
                      onChange={(e) => setExperience(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                    />
                  </div>
                  <div>
                    <label htmlFor="doc-reg-fee" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                      Fee (PKR)
                    </label>
                    <input
                      id="doc-reg-fee"
                      type="number"
                      min={0}
                      max={1000000}
                      value={consultationFee}
                      onChange={(e) => setConsultationFee(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="doc-reg-clinic" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Clinic / Hospital Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-clinic"
                    type="text"
                    required
                    maxLength={200}
                    value={clinicName}
                    onChange={(e) => setClinicName(e.target.value)}
                    placeholder="e.g. Markaz Medical Center"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                <div>
                  <label htmlFor="doc-reg-address" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Clinic Address <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="doc-reg-address"
                    type="text"
                    required
                    maxLength={1000}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="e.g. Street 4, Phase 2, Hayatabad, Peshawar"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="doc-reg-bio" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Professional Bio
                  </label>
                  <span className="text-[10px] text-slate-400">Optional</span>
                </div>
                <textarea
                  id="doc-reg-bio"
                  rows={2}
                  maxLength={2000}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Briefly describe your clinical background and patient care focus"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10 resize-y"
                />
              </div>
            </fieldset>

            <button
              type="submit"
              disabled={submitting || loadingLookups}
              className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition disabled:opacity-55 cursor-pointer"
            >
              {submitting ? "Creating Doctor Account..." : "Submit Doctor Application"}
            </button>
          </form>

          <div className="mt-6 pt-6 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs sm:text-sm text-slate-500">
            <p>
              Already registered?{" "}
              <Link href="/login" className="font-bold text-[#0F766E] hover:underline">
                Sign In
              </Link>
            </p>
            <p>
              Are you a patient?{" "}
              <Link href="/register" className="font-bold text-[#0F766E] hover:underline">
                Patient Registration
              </Link>
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
