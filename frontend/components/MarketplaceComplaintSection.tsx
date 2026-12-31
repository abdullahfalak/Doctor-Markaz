"use client";

import { FormEvent, useState } from "react";
import { submitMarketplaceComplaint } from "@/lib/marketplaceApi";

export type ComplaintTargetOption =
  | "order"
  | "booking"
  | "pharmacy"
  | "laboratory"
  | "rider";

export type ComplaintReferenceHint = {
  label: string;
  targetType: ComplaintTargetOption;
  targetId: number;
};

const TARGET_LABELS: Record<ComplaintTargetOption, string> = {
  order: "Pharmacy Order",
  booking: "Laboratory Booking",
  pharmacy: "Pharmacy Partner",
  laboratory: "Diagnostic Laboratory",
  rider: "Delivery Rider / Collector",
};

const ALLOWED_TARGETS_BY_ROLE: Record<
  "patient" | "pharmacy" | "laboratory",
  ComplaintTargetOption[]
> = {
  patient: ["order", "booking", "pharmacy", "laboratory", "rider"],
  pharmacy: ["order", "rider", "pharmacy", "laboratory"],
  laboratory: ["booking", "rider", "laboratory", "pharmacy"],
};

export function MarketplaceComplaintSection({
  actorRole,
  idPrefix = "cmp",
  title = "Report a Marketplace Service Issue or Complaint",
  subtitle = "Submit an issue to Doctor Markaz Admin support using a verified order, booking, or partner reference.",
  referenceHints = [],
  onUnauthorized,
}: {
  actorRole: "patient" | "pharmacy" | "laboratory";
  idPrefix?: string;
  title?: string;
  subtitle?: string;
  referenceHints?: ComplaintReferenceHint[];
  onUnauthorized?: (reason?: string) => void;
}) {
  const allowedTargets = ALLOWED_TARGETS_BY_ROLE[actorRole];
  const [targetType, setTargetType] = useState<ComplaintTargetOption>(allowedTargets[0]);
  const [targetId, setTargetId] = useState("");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "error" | "success" | "info";
    text: string;
  } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setNotice(null);

    if (subject.trim().length < 3 || description.trim().length < 5) {
      setNotice({
        tone: "error",
        text: "Please enter a clear complaint subject (min 3 characters) and description (min 5 characters).",
      });
      return;
    }

    const parsedId = targetId.trim() ? Number(targetId.trim()) : null;
    if (targetId.trim() && (!Number.isInteger(parsedId) || (parsedId ?? 0) <= 0)) {
      setNotice({ tone: "error", text: "Target reference ID must be a positive number." });
      return;
    }

    setSubmitting(true);
    const res = await submitMarketplaceComplaint({
      target_type: targetType,
      target_id: parsedId,
      subject: subject.trim(),
      description: description.trim(),
    });
    setSubmitting(false);

    if (!res.ok) {
      if (res.unauthorized && onUnauthorized) {
        onUnauthorized(res.message);
        return;
      }
      setNotice({
        tone: res.backendPending ? "info" : "error",
        text: res.message,
      });
      return;
    }

    setSubject("");
    setDescription("");
    setTargetId("");
    setNotice({
      tone: "success",
      text:
        res.data.message ||
        "Complaint submitted for Doctor Markaz Admin review.",
    });
  };

  return (
    <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 space-y-4">
      <div>
        <h3 className="text-base sm:text-lg font-extrabold text-[#1E293B]">{title}</h3>
        <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
        <p className="text-[11px] text-slate-500 mt-1">
          Submitted complaints are reviewed directly by Doctor Markaz Admin. Live complaint status history for non-admin accounts requires a future backend listing endpoint.
        </p>
      </div>

      {referenceHints.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Quick Fill Reference
          </p>
          <div className="flex flex-wrap gap-1.5">
            {referenceHints.slice(0, 6).map((hint) => (
              <button
                key={`${hint.targetType}-${hint.targetId}`}
                type="button"
                onClick={() => {
                  setTargetType(hint.targetType);
                  setTargetId(String(hint.targetId));
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 hover:bg-teal-50 hover:border-teal-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 cursor-pointer"
              >
                {hint.label} (#{hint.targetId})
              </button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label
              htmlFor={`${idPrefix}-type`}
              className="block text-xs font-bold text-slate-700 mb-1"
            >
              Related To
            </label>
            <select
              id={`${idPrefix}-type`}
              value={targetType}
              onChange={(e) => setTargetType(e.target.value as ComplaintTargetOption)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
            >
              {allowedTargets.map((opt) => (
                <option key={opt} value={opt}>
                  {TARGET_LABELS[opt]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor={`${idPrefix}-id`}
              className="block text-xs font-bold text-slate-700 mb-1"
            >
              Reference ID (Optional)
            </label>
            <input
              id={`${idPrefix}-id`}
              type="number"
              min={1}
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              placeholder="Numeric record ID"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor={`${idPrefix}-subj`}
              className="block text-xs font-bold text-slate-700 mb-1"
            >
              Subject *
            </label>
            <input
              id={`${idPrefix}-subj`}
              type="text"
              required
              maxLength={200}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g., Delayed dispatch or service issue"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor={`${idPrefix}-desc`}
            className="block text-xs font-bold text-slate-700 mb-1"
          >
            Issue Details *
          </label>
          <textarea
            id={`${idPrefix}-desc`}
            required
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what happened so an administrator can investigate..."
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
          />
        </div>

        {notice && (
          <div
            role={notice.tone === "error" ? "alert" : "status"}
            className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
              notice.tone === "error"
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : notice.tone === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            {notice.text}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-white cursor-pointer"
        >
          {submitting ? "Submitting Complaint..." : "Submit Complaint"}
        </button>
      </form>
    </section>
  );
}
