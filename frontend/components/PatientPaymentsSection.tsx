"use client";

import { useCallback, useEffect, useState } from "react";
import {
  API_URL,
  formatCurrencyPkr,
  formatDate,
  formatPaymentMethodLabel,
  formatTime,
  getPaymentStatusBadge,
  mergePaginatedById,
  resolveHasMore,
} from "@/lib/api";

type PatientPaymentRecord = {
  payment_id: number;
  appointment_id: number;
  appointment_date: string;
  appointment_time: string;
  appointment_status: string;
  token_number?: string | number | null;
  consultation_mode?: string;
  doctor_id: number;
  doctor_name: string;
  specialization?: string | null;
  clinic_name?: string | null;
  consultation_fee: number;
  amount: number;
  currency: string;
  payment_method: string;
  payment_status: string;
  transaction_reference?: string | null;
  provider?: string | null;
  failure_reason?: string | null;
  paid_at?: string | null;
  verified_at?: string | null;
  cancelled_at?: string | null;
  refunded_at?: string | null;
  created_at: string;
};

type PaymentSummary = {
  paid_total: number;
  pending_total: number;
  refunded_total: number;
  total_records: number;
};

function formatDisplayTimestamp(isoString: string | null | undefined): string {
  if (!isoString) return "—";
  try {
    return new Date(isoString).toLocaleString("en-PK", {
      timeZone: "Asia/Karachi",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return isoString;
  }
}

export default function PatientPaymentsSection({
  onUnauthorized,
  refreshTrigger = 0,
}: {
  onUnauthorized: () => void;
  refreshTrigger?: number;
}) {
  const [payments, setPayments] = useState<PatientPaymentRecord[]>([]);
  const [summary, setSummary] = useState<PaymentSummary>({
    paid_total: 0,
    pending_total: 0,
    refunded_total: 0,
    total_records: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [totalPayments, setTotalPayments] = useState(0);
  const [hasMorePayments, setHasMorePayments] = useState(false);
  const [error, setError] = useState("");

  const fetchPayments = useCallback(
    async ({ showLoading = false, offset = 0, append = false } = {}) => {
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      if (!token) {
        onUnauthorized();
        return;
      }

      if (append) {
        setLoadingMore(true);
      } else if (showLoading) {
        setLoading(true);
      }

      try {
        const query = offset > 0 ? `?offset=${offset}` : "";
        const res = await fetch(`${API_URL}/api/payments/my${query}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.status === 401) {
          onUnauthorized();
          return;
        }

        const data = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message || "Failed to load payment records.");
          return;
        }

        setError("");
        const incoming: PatientPaymentRecord[] = data.payments || [];
        setPayments((prev) =>
          append ? mergePaginatedById(prev, incoming, "payment_id") : incoming
        );
        if (data.summary) {
          setSummary(data.summary);
        }
        const total = Number(data.total ?? data.summary?.total_records ?? (append ? offset : 0) + incoming.length);
        setTotalPayments(Number.isFinite(total) ? total : incoming.length);
        setHasMorePayments(resolveHasMore(data, (append ? offset : 0) + incoming.length));
      } catch {
        setError("Unable to load payment records. Please try again.");
      } finally {
        if (append) {
          setLoadingMore(false);
        } else {
          setLoading(false);
        }
      }
    },
    [onUnauthorized]
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        return fetchPayments();
      }
      return undefined;
    });
    return () => {
      active = false;
    };
  }, [fetchPayments, refreshTrigger]);

  return (
    <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-4 sm:p-6 shadow-sm space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
            Consultation Payments & Receipts
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Track consultation fees locked at booking, payment methods, confirmation status, and references.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchPayments({ showLoading: true })}
          disabled={loading}
          className="self-start sm:self-auto rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 px-3.5 py-2 text-xs font-bold text-slate-700 transition cursor-pointer disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/60 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            Paid Total
          </p>
          <p className="mt-1 text-xl font-black text-emerald-900">
            {formatCurrencyPkr(summary.paid_total)}
          </p>
        </div>

        <div className="rounded-2xl border border-amber-200/80 bg-amber-50/60 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
            Pending Cash / Due
          </p>
          <p className="mt-1 text-xl font-black text-amber-900">
            {formatCurrencyPkr(summary.pending_total)}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Payment Records
          </p>
          <p className="mt-1 text-xl font-black text-slate-800">{summary.total_records}</p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void fetchPayments()}
            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-10 text-center text-sm text-slate-500">Loading your payment history...</div>
      ) : payments.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-8 text-center">
          <p className="text-sm font-bold text-slate-700">No payment records yet</p>
          <p className="mt-1 text-xs text-slate-500">
            When you book an appointment, your consultation fee and payment receipt details appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {payments.map((item) => {
            const badge = getPaymentStatusBadge(item.payment_status);
            const paymentDateDisplay =
              item.paid_at || item.verified_at || item.cancelled_at || item.refunded_at || item.created_at;

            return (
              <div
                key={item.payment_id}
                className="rounded-2xl border border-slate-200/80 bg-slate-50/50 p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold text-[#1E293B]">
                      {item.doctor_name}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.badgeClass}`}
                    >
                      {badge.label}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-500">
                      Appt #{item.appointment_id}
                      {item.token_number ? ` • Token #${item.token_number}` : ""}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600">
                    {item.specialization ? `${item.specialization} • ` : ""}
                    {item.clinic_name || "Clinic Consultation"} •{" "}
                    <span className="font-semibold text-slate-800">
                      {formatDate(item.appointment_date)} at {formatTime(item.appointment_time)}
                    </span>
                  </p>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 pt-0.5">
                    <span>
                      Method:{" "}
                      <strong className="text-slate-700">
                        {formatPaymentMethodLabel(item.payment_method)}
                      </strong>
                    </span>
                    <span>
                      Ref:{" "}
                      <code className="rounded bg-white px-1.5 py-0.5 text-[11px] font-mono text-slate-700 border border-slate-200">
                        {item.transaction_reference || "—"}
                      </code>
                    </span>
                    <span>
                      {item.paid_at ? "Paid on" : "Updated"}:{" "}
                      <strong className="text-slate-700">
                        {formatDisplayTimestamp(paymentDateDisplay)}
                      </strong>
                    </span>
                  </div>

                  {item.failure_reason && item.payment_status === "failed" && (
                    <p className="text-xs font-medium text-rose-700 pt-1">
                      Failure note: {item.failure_reason}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between md:flex-col md:items-end gap-1 shrink-0 border-t md:border-t-0 pt-3 md:pt-0 border-slate-200/70">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Consultation Fee
                  </span>
                  <span className="text-lg font-black text-[#0F766E]">
                    {formatCurrencyPkr(item.consultation_fee)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && hasMorePayments && (
        <div className="mt-5 flex flex-col items-center gap-2">
          <p className="text-xs font-medium text-slate-500">
            Showing {payments.length} of {totalPayments || summary.total_records} payment records
          </p>
          <button
            type="button"
            onClick={() => void fetchPayments({ offset: payments.length, append: true })}
            disabled={loadingMore}
            className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-5 py-2 text-xs sm:text-sm font-bold text-[#0F766E] shadow-2xs transition disabled:opacity-60 cursor-pointer"
          >
            {loadingMore ? "Loading more payments..." : "Load More Payments"}
          </button>
        </div>
      )}
    </section>
  );
}
