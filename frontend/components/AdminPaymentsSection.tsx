"use client";

import { useCallback, useEffect, useState } from "react";
import {
  API_URL,
  formatCurrencyPkr,
  formatDate,
  formatDoctorDisplayName,
  formatPaymentMethodLabel,
  formatTime,
  getPaymentStatusBadge,
} from "@/lib/api";

type AdminPaymentItem = {
  payment_id: number;
  appointment_id: number;
  appointment_date: string;
  appointment_time: string;
  appointment_status: string;
  token_number?: string | number | null;
  doctor_id: number;
  doctor_name: string;
  patient_name: string;
  consultation_fee: number;
  amount: number;
  currency: string;
  payment_method: string;
  payment_status: string;
  transaction_reference?: string | null;
  provider?: string | null;
  verified_by_name?: string | null;
  paid_at?: string | null;
  created_at: string;
};

type AdminPaymentSummary = {
  collected_paid_total: number;
  pending_total: number;
  refunded_total: number;
  paid_count: number;
  pending_count: number;
  failed_or_cancelled_count: number;
  total_count: number;
};

type GatewayConfig = {
  online_payment_enabled: boolean;
  provider: string | null;
  message: string;
};

export default function AdminPaymentsSection({
  onUnauthorized,
}: {
  onUnauthorized: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [statusFilter, setStatusFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [confirmingApptId, setConfirmingApptId] = useState<number | null>(null);

  const [summary, setSummary] = useState<AdminPaymentSummary>({
    collected_paid_total: 0,
    pending_total: 0,
    refunded_total: 0,
    paid_count: 0,
    pending_count: 0,
    failed_or_cancelled_count: 0,
    total_count: 0,
  });
  const [gatewayConfig, setGatewayConfig] = useState<GatewayConfig | null>(null);
  const [payments, setPayments] = useState<AdminPaymentItem[]>([]);

  const fetchPayments = useCallback(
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
        const params = new URLSearchParams();
        if (statusFilter) params.set("status", statusFilter);
        if (dateFrom) params.set("date_from", dateFrom);
        if (dateTo) params.set("date_to", dateTo);
        if (searchTerm.trim()) params.set("search", searchTerm.trim());

        const qs = params.toString() ? `?${params.toString()}` : "";
        const res = await fetch(`${API_URL}/api/admin/payments${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.status === 401) {
          onUnauthorized();
          return;
        }

        const data = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message || "Failed to load admin payments.");
          return;
        }

        setError("");
        if (data.summary) setSummary(data.summary);
        if (data.gateway_config) setGatewayConfig(data.gateway_config);
        setPayments(data.payments || []);
      } catch {
        setError("Unable to load payment records.");
      } finally {
        setLoading(false);
      }
    },
    [dateFrom, dateTo, onUnauthorized, searchTerm, statusFilter]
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
  }, [fetchPayments]);

  const handleMarkCashPaid = async (appointmentId: number) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      onUnauthorized();
      return;
    }

    try {
      setConfirmingApptId(appointmentId);
      setError("");
      setMessage("");

      const res = await fetch(`${API_URL}/api/admin/payments/${appointmentId}/mark-paid`, {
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
        setError(data.message || "Failed to confirm cash payment.");
        return;
      }

      setMessage(`Cash payment confirmed for Appointment #${appointmentId}.`);
      await fetchPayments();
    } catch {
      setError("Unable to confirm payment.");
    } finally {
      setConfirmingApptId(null);
    }
  };

  return (
    <section className="mb-8 sm:mb-10 overflow-hidden rounded-2xl sm:rounded-3xl border border-slate-200/80 bg-white shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 p-4 sm:px-6 sm:py-5">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
            Payment Monitoring & Cash Reconciliation
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Review consultation fee snapshots, filter by status or date, and verify cash payments.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchPayments({ showLoading: true })}
          disabled={loading}
          className="self-start sm:self-auto rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 px-3.5 py-2 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh Payments"}
        </button>
      </div>

      <div className="p-4 sm:p-6 space-y-5">
        {gatewayConfig && !gatewayConfig.online_payment_enabled && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <strong>Online Gateway Status:</strong> {gatewayConfig.message}
          </div>
        )}

        {/* Totals */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
              Collected Paid
            </p>
            <p className="mt-1 text-lg sm:text-xl font-black text-emerald-900">
              {formatCurrencyPkr(summary.collected_paid_total)}
            </p>
            <p className="text-[11px] text-emerald-700">{summary.paid_count} paid</p>
          </div>

          <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
              Pending Dues
            </p>
            <p className="mt-1 text-lg sm:text-xl font-black text-amber-900">
              {formatCurrencyPkr(summary.pending_total)}
            </p>
            <p className="text-[11px] text-amber-700">{summary.pending_count} pending</p>
          </div>

          <div className="rounded-2xl border border-purple-200 bg-purple-50/60 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-purple-700">
              Refunded
            </p>
            <p className="mt-1 text-lg sm:text-xl font-black text-purple-900">
              {formatCurrencyPkr(summary.refunded_total)}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Total Records
            </p>
            <p className="mt-1 text-lg sm:text-xl font-black text-slate-800">{summary.total_count}</p>
            <p className="text-[11px] text-slate-500">
              {summary.failed_or_cancelled_count} failed/cancelled
            </p>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search Appt #, Ref, Doctor, Patient..."
            className="min-h-[42px] rounded-xl border border-slate-200 px-3.5 py-2 text-xs sm:text-sm text-slate-800 focus:border-[#0F766E] focus:outline-none"
          />

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter admin payments by status"
            className="min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 focus:border-[#0F766E] focus:outline-none"
          >
            <option value="">All Payment Statuses</option>
            <option value="pending">Pending</option>
            <option value="paid">Paid</option>
            <option value="cancelled">Cancelled</option>
            <option value="failed">Failed</option>
            <option value="refunded">Refunded</option>
          </select>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            aria-label="Filter payments from date"
            className="min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 text-xs sm:text-sm text-slate-700 focus:border-[#0F766E] focus:outline-none"
          />

          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            aria-label="Filter payments to date"
            className="min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 text-xs sm:text-sm text-slate-700 focus:border-[#0F766E] focus:outline-none"
          />
        </div>

        {message && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
            {message}
          </div>
        )}
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="py-8 text-center text-sm text-slate-500">Loading payment records...</div>
        ) : payments.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
            No payment records match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-slate-50 border-y border-slate-200/70">
                <tr>
                  <th className="px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Appointment
                  </th>
                  <th className="px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Patient / Doctor
                  </th>
                  <th className="px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Method / Ref
                  </th>
                  <th className="px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Amount
                  </th>
                  <th className="px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Status
                  </th>
                  <th className="px-3 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500 text-right">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((item) => {
                  const badge = getPaymentStatusBadge(item.payment_status);
                  const canConfirmCash =
                    item.payment_method !== "online" &&
                    (item.payment_status === "pending" || item.payment_status === "submitted") &&
                    item.appointment_status !== "cancelled";

                  return (
                    <tr key={item.payment_id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-3 whitespace-nowrap">
                        <p className="font-bold text-slate-800">#{item.appointment_id}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatDate(item.appointment_date)} {formatTime(item.appointment_time)}
                        </p>
                      </td>

                      <td className="px-3 py-3">
                        <p className="font-bold text-slate-800">{item.patient_name}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatDoctorDisplayName(item.doctor_name)}
                        </p>
                      </td>

                      <td className="px-3 py-3">
                        <p className="font-semibold text-slate-700">
                          {formatPaymentMethodLabel(item.payment_method)}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {item.transaction_reference || "—"}
                        </p>
                      </td>

                      <td className="px-3 py-3 font-extrabold text-[#0F766E] whitespace-nowrap">
                        {formatCurrencyPkr(item.amount)}
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.badgeClass}`}
                        >
                          {badge.label}
                        </span>
                      </td>

                      <td className="px-3 py-3 text-right whitespace-nowrap">
                        {canConfirmCash ? (
                          <button
                            type="button"
                            onClick={() => void handleMarkCashPaid(item.appointment_id)}
                            disabled={confirmingApptId === item.appointment_id}
                            className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white transition cursor-pointer disabled:opacity-50"
                          >
                            {confirmingApptId === item.appointment_id
                              ? "Confirming..."
                              : "Confirm Cash Paid"}
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {item.payment_status === "paid" ? "Settled" : "—"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
