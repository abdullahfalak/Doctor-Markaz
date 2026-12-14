"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  API_URL,
  formatCurrencyPkr,
  formatDate,
  formatPaymentMethodLabel,
  formatTime,
  getPaymentStatusBadge,
} from "@/lib/api";

type DoctorPaymentItem = {
  payment_id: number;
  appointment_id: number;
  appointment_date: string;
  appointment_time: string;
  appointment_status: string;
  token_number?: string | number | null;
  consultation_mode?: string;
  patient_name: string;
  consultation_fee: number;
  amount: number;
  currency: string;
  payment_method: string;
  payment_status: string;
  transaction_reference?: string | null;
  verified_at?: string | null;
  verified_by_name?: string | null;
  paid_at?: string | null;
  cancelled_at?: string | null;
  created_at: string;
};

type DoctorPaymentSummary = {
  collected_paid_total: number;
  pending_cash_total: number;
  pending_online_total: number;
  refunded_total: number;
  gross_active_fees_total: number;
  paid_appointments_count: number;
  pending_cash_count: number;
  cancelled_or_failed_count: number;
  total_payment_records: number;
};

type DailyEarning = {
  earning_date: string;
  paid_count: number;
  collected_amount: number;
};

export default function DoctorPaymentsSection({
  onUnauthorized,
  onPaymentUpdated,
}: {
  onUnauthorized: () => void;
  onPaymentUpdated?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [actionError, setActionError] = useState("");

  const [consultationFeeInput, setConsultationFeeInput] = useState("0");
  const [currentFee, setCurrentFee] = useState(0);
  const [savingFee, setSavingFee] = useState(false);

  const [statusFilter, setStatusFilter] = useState("");
  const [confirmingApptId, setConfirmingApptId] = useState<number | null>(null);

  const [summary, setSummary] = useState<DoctorPaymentSummary>({
    collected_paid_total: 0,
    pending_cash_total: 0,
    pending_online_total: 0,
    refunded_total: 0,
    gross_active_fees_total: 0,
    paid_appointments_count: 0,
    pending_cash_count: 0,
    cancelled_or_failed_count: 0,
    total_payment_records: 0,
  });
  const [dailyEarnings, setDailyEarnings] = useState<DailyEarning[]>([]);
  const [payments, setPayments] = useState<DoctorPaymentItem[]>([]);

  const fetchDoctorPayments = useCallback(
    async ({ showLoading = false } = {}) => {
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      if (!token) {
        onUnauthorized();
        return;
      }

      if (showLoading) {
        setLoading(true);
      }

      try {
        const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : "";
        const res = await fetch(`${API_URL}/api/doctor/payments${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.status === 401) {
          onUnauthorized();
          return;
        }

        const data = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message || "Failed to load doctor payments.");
          return;
        }

        setError("");
        const feeValue = Number(data.consultation_fee ?? 0);
        setCurrentFee(feeValue);
        setConsultationFeeInput(String(feeValue));
        if (data.summary) setSummary(data.summary);
        setDailyEarnings(data.daily_earnings || []);
        setPayments(data.payments || []);
      } catch {
        setError("Unable to load payment & earnings data.");
      } finally {
        setLoading(false);
      }
    },
    [onUnauthorized, statusFilter]
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        return fetchDoctorPayments();
      }
      return undefined;
    });
    return () => {
      active = false;
    };
  }, [fetchDoctorPayments]);

  const handleFeeUpdate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setActionError("");
    setActionMessage("");

    const parsedFee = consultationFeeInput === "" ? NaN : Number(consultationFeeInput);
    if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
      setActionError("Consultation fee must be between Rs. 0 and Rs. 1,000,000.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setSavingFee(true);
      const res = await fetch(`${API_URL}/api/doctor/consultation-fee`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ consultation_fee: parsedFee }),
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setActionError(data.message || "Failed to update consultation fee.");
        return;
      }

      const updatedFee = Number(data.consultation_fee ?? parsedFee);
      setCurrentFee(updatedFee);
      setConsultationFeeInput(String(updatedFee));
      setActionMessage(
        `Consultation fee updated to ${formatCurrencyPkr(updatedFee)}. Future bookings will use this fee while existing appointment fees stay locked.`
      );
      onPaymentUpdated?.();
    } catch {
      setActionError("Unable to connect to server while saving fee.");
    } finally {
      setSavingFee(false);
    }
  };

  const handleMarkCashPaid = async (appointmentId: number) => {
    setActionError("");
    setActionMessage("");

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setConfirmingApptId(appointmentId);
      const res = await fetch(`${API_URL}/api/doctor/payments/${appointmentId}/mark-paid`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });

      if (res.status === 401) {
        onUnauthorized();
        return;
      }

      const data = await res.json();
      if (!res.ok || !data.success) {
        setActionError(data.message || "Could not confirm cash payment.");
        return;
      }

      setActionMessage(
        `Cash payment confirmed for Appointment #${appointmentId}.`
      );
      await fetchDoctorPayments();
      onPaymentUpdated?.();
    } catch {
      setActionError("Unable to connect to server while confirming payment.");
    } finally {
      setConfirmingApptId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Consultation Fee Quick Management */}
      <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
              Consultation Fee Settings
            </h2>
            <p className="text-xs text-slate-500">
              Current active fee:{" "}
              <strong className="text-[#0F766E]">{formatCurrencyPkr(currentFee)}</strong>. Changing
              your fee only applies to future bookings; previously booked appointments keep their
              original fee snapshot.
            </p>
          </div>

          <form onSubmit={handleFeeUpdate} className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
            <div className="relative">
              <label htmlFor="doctor-fee-quick-input" className="sr-only">
                Consultation Fee (PKR)
              </label>
              <input
                id="doctor-fee-quick-input"
                type="number"
                min={0}
                max={1000000}
                step="50"
                value={consultationFeeInput}
                onChange={(e) => setConsultationFeeInput(e.target.value)}
                className="w-full sm:w-44 min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm font-bold text-[#1E293B] outline-none focus:border-[#0F766E] focus:bg-white focus:ring-2 focus:ring-teal-500/20"
              />
            </div>
            <button
              type="submit"
              disabled={savingFee}
              className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {savingFee ? "Saving..." : "Update Fee"}
            </button>
          </form>
        </div>

        {actionMessage && (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800">
            {actionMessage}
          </div>
        )}
        {actionError && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-700">
            {actionError}
          </div>
        )}
      </section>

      {/* Earnings Summary Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl border border-emerald-200/80 bg-white p-4 sm:p-5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
            Verified Collected Earnings
          </p>
          <p className="mt-1.5 text-2xl font-black text-emerald-800">
            {formatCurrencyPkr(summary.collected_paid_total)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Excludes pending, failed, cancelled & refunded
          </p>
        </div>

        <div className="rounded-2xl border border-amber-200/80 bg-white p-4 sm:p-5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
            Pending Cash Collections
          </p>
          <p className="mt-1.5 text-2xl font-black text-amber-700">
            {formatCurrencyPkr(summary.pending_cash_total)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {summary.pending_cash_count} appointment{summary.pending_cash_count === 1 ? "" : "s"} awaiting cash confirmation
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Paid Appointments
          </p>
          <p className="mt-1.5 text-2xl font-black text-[#1E293B]">
            {summary.paid_appointments_count}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {summary.cancelled_or_failed_count} cancelled / failed record(s)
          </p>
        </div>

        <div className="rounded-2xl border border-teal-200/80 bg-white p-4 sm:p-5 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
            Gross Active Fees
          </p>
          <p className="mt-1.5 text-2xl font-black text-[#0F766E]">
            {formatCurrencyPkr(summary.gross_active_fees_total)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Paid + active pending bookings combined
          </p>
        </div>
      </section>

      {/* Date-Wise Collected Earnings */}
      {dailyEarnings.length > 0 && (
        <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-4 sm:p-6 shadow-sm">
          <h3 className="text-base sm:text-lg font-bold text-[#1E293B] mb-3">
            Date-Wise Collected Earnings
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {dailyEarnings.map((day) => (
              <div
                key={day.earning_date}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
              >
                <p className="text-xs font-bold text-slate-600">{formatDate(day.earning_date)}</p>
                <p className="mt-1 text-lg font-black text-[#0F766E]">
                  {formatCurrencyPkr(day.collected_amount)}
                </p>
                <p className="text-[11px] text-slate-500">
                  {day.paid_count} paid visit{day.paid_count === 1 ? "" : "s"}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Payment Ledger & Cash Confirmation */}
      <section className="rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white p-4 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-[#1E293B]">
              Appointment Payments History
            </h3>
            <p className="text-xs text-slate-500">
              Confirm cash received at the clinic or review payment statuses across your appointments.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => {
                setLoading(true);
                setStatusFilter(e.target.value);
              }}
              aria-label="Filter payments by status"
              className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 focus:border-[#0F766E] focus:outline-none"
            >
              <option value="">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="paid">Paid</option>
              <option value="cancelled">Cancelled</option>
              <option value="failed">Failed</option>
              <option value="refunded">Refunded</option>
            </select>

            <button
              type="button"
              onClick={() => void fetchDoctorPayments({ showLoading: true })}
              disabled={loading}
              className="min-h-[40px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
            >
              {loading ? "..." : "Refresh"}
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-10 text-center text-sm text-slate-500">Loading payment ledger...</div>
        ) : payments.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-8 text-center">
            <p className="text-sm font-bold text-slate-700">No payment records found</p>
            <p className="mt-1 text-xs text-slate-500">
              Booked appointments and collected clinic fees will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {payments.map((item) => {
              const badge = getPaymentStatusBadge(item.payment_status);
              const canConfirmCash =
                item.payment_method !== "online" &&
                (item.payment_status === "pending" || item.payment_status === "submitted") &&
                item.appointment_status !== "cancelled";

              return (
                <div
                  key={item.payment_id}
                  className="rounded-2xl border border-slate-200/80 bg-slate-50/50 p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-extrabold text-[#1E293B]">
                        {item.patient_name}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.badgeClass}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500">
                        Appt #{item.appointment_id} ({item.appointment_status})
                        {item.token_number ? ` • Token #${item.token_number}` : ""}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600">
                      {formatDate(item.appointment_date)} at {formatTime(item.appointment_time)} •{" "}
                      <strong>{formatPaymentMethodLabel(item.payment_method)}</strong>
                      {item.transaction_reference ? ` • Ref: ${item.transaction_reference}` : ""}
                    </p>

                    {item.verified_at && item.verified_by_name && (
                      <p className="text-[11px] text-emerald-700 font-semibold">
                        Confirmed by {item.verified_by_name}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between md:justify-end gap-3 shrink-0 border-t md:border-t-0 pt-3 md:pt-0 border-slate-200/70">
                    <span className="text-base sm:text-lg font-black text-[#0F766E]">
                      {formatCurrencyPkr(item.consultation_fee)}
                    </span>

                    {canConfirmCash && (
                      <button
                        type="button"
                        onClick={() => void handleMarkCashPaid(item.appointment_id)}
                        disabled={confirmingApptId === item.appointment_id}
                        className="min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-50"
                      >
                        {confirmingApptId === item.appointment_id
                          ? "Confirming..."
                          : "Mark Cash Paid"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
