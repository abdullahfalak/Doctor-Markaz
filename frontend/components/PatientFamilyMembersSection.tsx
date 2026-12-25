"use client";

import { FormEvent, useCallback, useRef, useState } from "react";
import { formatDate, getTodayString } from "@/lib/api";
import { useModalAccessibility } from "@/lib/useModalAccessibility";
import {
  BLOOD_GROUPS,
  computeDisplayAge,
  createPatientFamilyMember,
  deactivatePatientFamilyMember,
  FAMILY_GENDERS,
  FAMILY_RELATIONSHIPS,
  formatRelationshipLabel,
  updatePatientFamilyMember,
  type FamilyMember,
} from "@/lib/clinicalApi";

export function PatientFamilyMembersSection({
  members,
  loading,
  error,
  includeInactive,
  onToggleIncludeInactive,
  onReload,
  onUnauthorized,
}: {
  members: FamilyMember[];
  loading: boolean;
  error: string;
  includeInactive: boolean;
  onToggleIncludeInactive: (nextVal: boolean) => void;
  onReload: () => Promise<void>;
  onUnauthorized: (reason?: string) => void;
}) {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [fullName, setFullName] = useState("");
  const [relationship, setRelationship] = useState("child");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [gender, setGender] = useState("");
  const [bloodGroup, setBloodGroup] = useState("");
  const [phone, setPhone] = useState("");
  const [allergiesSummary, setAllergiesSummary] = useState("");
  const [chronicConditionsSummary, setChronicConditionsSummary] = useState("");
  const [canViewRecords, setCanViewRecords] = useState(true);
  const [canBookAppointments, setCanBookAppointments] = useState(true);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [actionError, setActionError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [deactivateTarget, setDeactivateTarget] = useState<FamilyMember | null>(null);
  const [deactivating, setDeactivating] = useState(false);

  const fullNameInputRef = useRef<HTMLInputElement | null>(null);
  const deactivateCancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const todayPkt = getTodayString();

  const resetForm = useCallback(() => {
    setEditingMember(null);
    setFullName("");
    setRelationship("child");
    setDateOfBirth("");
    setGender("");
    setBloodGroup("");
    setPhone("");
    setAllergiesSummary("");
    setChronicConditionsSummary("");
    setCanViewRecords(true);
    setCanBookAppointments(true);
    setConsentConfirmed(false);
    setFormError("");
  }, []);

  const handleCloseFormModal = useCallback(() => {
    if (submitting) return;
    setIsFormOpen(false);
    resetForm();
  }, [submitting, resetForm]);

  const handleCloseDeactivateModal = useCallback(() => {
    if (deactivating) return;
    setDeactivateTarget(null);
  }, [deactivating]);

  const {
    dialogRef: formDialogRef,
    titleId: formTitleId,
  } = useModalAccessibility({
    isOpen: isFormOpen,
    onClose: handleCloseFormModal,
    disabled: submitting,
    initialFocusRef: fullNameInputRef,
  });

  const {
    dialogRef: deactivateDialogRef,
    titleId: deactivateTitleId,
    descriptionId: deactivateDescriptionId,
  } = useModalAccessibility({
    isOpen: Boolean(deactivateTarget),
    onClose: handleCloseDeactivateModal,
    disabled: deactivating,
    initialFocusRef: deactivateCancelBtnRef,
  });

  const openAdd = () => {
    resetForm();
    setIsFormOpen(true);
  };

  const openEdit = (member: FamilyMember) => {
    setEditingMember(member);
    setFullName(member.full_name);
    setRelationship(member.relationship || "child");
    setDateOfBirth(member.date_of_birth ? String(member.date_of_birth).slice(0, 10) : "");
    setGender(member.gender || "");
    setBloodGroup(member.blood_group || "");
    setPhone(member.phone || "");
    setAllergiesSummary(member.allergies_summary || "");
    setChronicConditionsSummary(member.chronic_conditions_summary || "");
    setCanViewRecords(Boolean(member.can_view_records));
    setCanBookAppointments(Boolean(member.can_book_appointments));
    setConsentConfirmed(Boolean(member.consent_confirmed));
    setFormError("");
    setIsFormOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError("");
    setSuccessMsg("");
    setActionError("");

    const trimmedName = fullName.trim();
    if (trimmedName.length < 2 || trimmedName.length > 100) {
      setFormError("Full name must be between 2 and 100 characters.");
      return;
    }
    if (dateOfBirth && dateOfBirth > todayPkt) {
      setFormError("Date of birth cannot be in the future.");
      return;
    }
    if (!editingMember && !consentConfirmed) {
      setFormError("Please confirm parent, guardian, or family member consent.");
      return;
    }

    setSubmitting(true);
    try {
      if (editingMember) {
        const res = await updatePatientFamilyMember(editingMember.id, {
          full_name: trimmedName,
          relationship,
          date_of_birth: dateOfBirth || null,
          gender: gender || null,
          blood_group: bloodGroup || null,
          phone: phone.trim() || null,
          allergies_summary: allergiesSummary.trim() || null,
          chronic_conditions_summary: chronicConditionsSummary.trim() || null,
          can_view_records: canViewRecords,
          can_book_appointments: canBookAppointments,
        });
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setFormError(res.message);
          return;
        }
        setSuccessMsg("Family member profile updated.");
      } else {
        const res = await createPatientFamilyMember({
          full_name: trimmedName,
          relationship,
          date_of_birth: dateOfBirth || null,
          gender: gender || null,
          blood_group: bloodGroup || null,
          phone: phone.trim() || null,
          allergies_summary: allergiesSummary.trim() || null,
          chronic_conditions_summary: chronicConditionsSummary.trim() || null,
          can_view_records: canViewRecords,
          can_book_appointments: canBookAppointments,
          consent_confirmed: consentConfirmed,
        });
        if (!res.ok) {
          if (res.unauthorized) {
            onUnauthorized(res.message);
            return;
          }
          setFormError(res.message);
          return;
        }
        setSuccessMsg("Family member profile added successfully.");
      }

      setIsFormOpen(false);
      resetForm();
      await onReload();
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeactivate = async () => {
    if (!deactivateTarget || deactivating) return;
    setDeactivating(true);
    setActionError("");
    const res = await deactivatePatientFamilyMember(deactivateTarget.id);
    setDeactivating(false);

    if (!res.ok) {
      if (res.unauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setActionError(res.message);
      return;
    }

    setDeactivateTarget(null);
    setSuccessMsg(
      "Family member profile deactivated. Historical appointments and medical records remain preserved."
    );
    await onReload();
  };

  return (
    <section className="space-y-5" aria-labelledby="family-members-heading">
      <div className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-2xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2
            id="family-members-heading"
            className="text-lg sm:text-xl font-extrabold text-[#1E293B]"
          >
            Family Member Profiles
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Manage dependents under your care to book appointments and share separate medical histories safely. Family members do not receive separate login access to your account.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => onToggleIncludeInactive(e.target.checked)}
              className="h-4 w-4 accent-[#0F766E]"
            />
            <span>Show deactivated profiles</span>
          </label>
          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-3 text-xs sm:text-sm font-bold text-white shadow-sm transition cursor-pointer min-h-[44px]"
          >
            + Add Family Member
          </button>
        </div>
      </div>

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

      {(error || actionError) && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800 flex items-center justify-between gap-3"
        >
          <span>{error || actionError}</span>
          <button
            type="button"
            onClick={() => void onReload()}
            className="rounded-lg bg-rose-700 hover:bg-rose-800 px-3 py-1.5 text-xs font-bold text-white cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-3xl border border-slate-200/80 bg-white p-10 text-center">
          <div className="mx-auto mb-3 h-9 w-9 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
          <p className="text-xs sm:text-sm font-semibold text-slate-600">
            Loading family member profiles...
          </p>
        </div>
      ) : members.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-base font-bold text-slate-800">
            No family members added yet
          </p>
          <p className="text-xs sm:text-sm text-slate-500 mt-1 max-w-md mx-auto">
            Add children, parents, or other dependents so you can book appointments for them in Peshawar while keeping each person&apos;s prescriptions separate.
          </p>
          <button
            type="button"
            onClick={openAdd}
            className="mt-5 inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white cursor-pointer"
          >
            + Add Family Member
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {members.map((m) => {
            const ageYears = computeDisplayAge(m.date_of_birth);
            return (
              <article
                key={m.id}
                className={`rounded-2xl border bg-white p-5 shadow-2xs flex flex-col justify-between gap-4 ${
                  m.is_active ? "border-slate-200/90" : "border-slate-200 bg-slate-50/80 opacity-85"
                }`}
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
                        {m.full_name}
                      </h3>
                      <p className="text-xs font-bold text-[#0F766E]">
                        {formatRelationshipLabel(m.relationship)}
                      </p>
                    </div>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                        m.is_active
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                          : "bg-slate-200 border-slate-300 text-slate-700"
                      }`}
                    >
                      {m.is_active ? "Active" : "Deactivated"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs text-slate-600">
                    {m.date_of_birth && (
                      <p>
                        <strong>DOB:</strong> {formatDate(m.date_of_birth)}
                        {ageYears !== null ? ` (${ageYears} yrs)` : ""}
                      </p>
                    )}
                    {m.gender && (
                      <p className="capitalize">
                        <strong>Gender:</strong> {m.gender}
                      </p>
                    )}
                    {m.blood_group && (
                      <p>
                        <strong>Blood Group:</strong> {m.blood_group}
                      </p>
                    )}
                    {m.phone && (
                      <p>
                        <strong>Phone:</strong> {m.phone}
                      </p>
                    )}
                  </div>

                  {m.allergies_summary && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs text-rose-900">
                      <strong>Allergies: </strong>
                      {m.allergies_summary}
                    </div>
                  )}

                  {m.chronic_conditions_summary && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                      <strong>Chronic Conditions: </strong>
                      {m.chronic_conditions_summary}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                        m.can_view_records
                          ? "bg-teal-50 border-teal-200 text-[#0F766E]"
                          : "bg-slate-100 border-slate-200 text-slate-600"
                      }`}
                    >
                      {m.can_view_records
                        ? "✓ Doctor Record Sharing Allowed"
                        : "✕ Record Sharing Off"}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                        m.can_book_appointments && m.is_active
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                          : "bg-slate-100 border-slate-200 text-slate-600"
                      }`}
                    >
                      {m.can_book_appointments && m.is_active
                        ? "✓ Booking Enabled"
                        : "✕ Booking Disabled"}
                    </span>
                  </div>
                </div>

                {m.is_active && (
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(m)}
                      className="rounded-xl border border-teal-200 bg-teal-50/60 hover:bg-teal-100 px-3.5 py-2 text-xs font-bold text-[#0F766E] cursor-pointer min-h-[38px]"
                    >
                      Edit Profile &amp; Permissions
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeactivateTarget(m)}
                      className="rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3.5 py-2 text-xs font-bold text-rose-700 cursor-pointer min-h-[38px]"
                    >
                      Deactivate
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Add/Edit Family Member Modal */}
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
                {editingMember ? "Edit Family Member" : "Add Family Member"}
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="fm-name" className="block text-xs font-bold text-slate-700 mb-1">
                    Full Name *
                  </label>
                  <input
                    ref={fullNameInputRef}
                    id="fm-name"
                    type="text"
                    required
                    maxLength={100}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g., Ayan Khan"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="fm-rel" className="block text-xs font-bold text-slate-700 mb-1">
                    Relationship *
                  </label>
                  <select
                    id="fm-rel"
                    value={relationship}
                    onChange={(e) => setRelationship(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  >
                    {FAMILY_RELATIONSHIPS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="fm-dob" className="block text-xs font-bold text-slate-700 mb-1">
                    Date of Birth
                  </label>
                  <input
                    id="fm-dob"
                    type="date"
                    max={todayPkt}
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="fm-gender" className="block text-xs font-bold text-slate-700 mb-1">
                    Gender
                  </label>
                  <select
                    id="fm-gender"
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  >
                    <option value="">Not specified</option>
                    {FAMILY_GENDERS.map((g) => (
                      <option key={g.value} value={g.value}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="fm-blood" className="block text-xs font-bold text-slate-700 mb-1">
                    Blood Group
                  </label>
                  <select
                    id="fm-blood"
                    value={bloodGroup}
                    onChange={(e) => setBloodGroup(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  >
                    <option value="">Unknown</option>
                    {BLOOD_GROUPS.map((bg) => (
                      <option key={bg} value={bg}>
                        {bg}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="fm-phone" className="block text-xs font-bold text-slate-700 mb-1">
                  Contact Number (Optional Pakistani Mobile)
                </label>
                <input
                  id="fm-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="03001234567 or +923001234567"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="fm-allergies" className="block text-xs font-bold text-slate-700 mb-1">
                  Known Allergies Summary (Optional)
                </label>
                <textarea
                  id="fm-allergies"
                  rows={2}
                  maxLength={1000}
                  value={allergiesSummary}
                  onChange={(e) => setAllergiesSummary(e.target.value)}
                  placeholder="e.g., Penicillin allergy, peanuts"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="fm-chronic" className="block text-xs font-bold text-slate-700 mb-1">
                  Chronic Conditions Summary (Optional)
                </label>
                <textarea
                  id="fm-chronic"
                  rows={2}
                  maxLength={1000}
                  value={chronicConditionsSummary}
                  onChange={(e) => setChronicConditionsSummary(e.target.value)}
                  placeholder="e.g., Asthma, Type 2 Diabetes"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Permissions
                </p>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={canViewRecords}
                    onChange={(e) => setCanViewRecords(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    Allow this family member&apos;s medical records to be shared with an authorized doctor.
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={canBookAppointments}
                    onChange={(e) => setCanBookAppointments(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                  />
                  <span className="text-xs text-slate-700 leading-relaxed">
                    Allow booking new clinic or video appointments under this family member profile.
                  </span>
                </label>
              </div>

              {!editingMember && (
                <label className="flex items-start gap-2.5 rounded-xl border border-teal-200 bg-teal-50/50 p-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={consentConfirmed}
                    onChange={(e) => setConsentConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#0F766E]"
                  />
                  <span className="text-xs text-slate-800 leading-relaxed font-medium">
                    I confirm I am the parent, legal guardian, or authorized representative with consent to manage this family member&apos;s appointments and medical records. *
                  </span>
                </label>
              )}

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
                    : editingMember
                      ? "Save Profile"
                      : "Add Family Member"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Deactivate Confirmation */}
      {deactivateTarget && (
        <div
          ref={deactivateDialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={deactivateTitleId}
          aria-describedby={deactivateDescriptionId}
        >
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl space-y-4">
            <h3 id={deactivateTitleId} className="text-base font-extrabold text-slate-900">
              Deactivate {deactivateTarget.full_name}?
            </h3>
            <p id={deactivateDescriptionId} className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Deactivating stops new appointments from being booked for this profile. Past appointments, prescriptions, and uploaded records remain preserved safely.
            </p>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
              <button
                ref={deactivateCancelBtnRef}
                type="button"
                onClick={handleCloseDeactivateModal}
                disabled={deactivating}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 cursor-pointer min-h-[42px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeactivate()}
                disabled={deactivating}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50 min-h-[42px]"
              >
                {deactivating ? "Deactivating..." : "Confirm Deactivate"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
