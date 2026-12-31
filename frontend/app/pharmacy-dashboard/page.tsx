"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatCurrencyPkr } from "@/lib/api";
import {
  getPharmacyDashboardOverview,
  updatePharmacyOrderAction,
  upsertPharmacyMedicine,
  type DeliveryRiderPartner,
  type PharmacyMedicineListing,
  type PharmacyOrder,
  type PharmacyOrderStatus,
  type PharmacyPartner,
} from "@/lib/marketplaceApi";
import { ConfirmDialog, type ConfirmDialogVariant } from "@/components/ConfirmDialog";
import { MarketplaceComplaintSection } from "@/components/MarketplaceComplaintSection";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";

type PendingOrderConfirm = {
  orderId: number;
  title: string;
  message: string;
  confirmLabel: string;
  loadingLabel: string;
  variant: ConfirmDialogVariant;
  payload: { status?: PharmacyOrderStatus; rider_id?: number | null };
};

export default function PharmacyDashboardPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [backendNotice, setBackendNotice] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [pharmacy, setPharmacy] = useState<PharmacyPartner | null>(null);
  const [medicines, setMedicines] = useState<PharmacyMedicineListing[]>([]);
  const [orders, setOrders] = useState<PharmacyOrder[]>([]);
  const [riders, setRiders] = useState<DeliveryRiderPartner[]>([]);
  const [activeTab, setActiveTab] = useState<"inventory" | "orders" | "support">("inventory");

  // Medicine editor state
  const [editingMedId, setEditingMedId] = useState<number | null>(null);
  const [medName, setMedName] = useState("");
  const [genericName, setGenericName] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [strength, setStrength] = useState("");
  const [dosageForm, setDosageForm] = useState("Tablet");
  const [pricePkr, setPricePkr] = useState("");
  const [stockQty, setStockQty] = useState("");
  const [requiresRx, setRequiresRx] = useState(true);
  const [medIsActive, setMedIsActive] = useState(true);
  const [savingMed, setSavingMed] = useState(false);
  const [updatingOrderId, setUpdatingOrderId] = useState<number | null>(null);
  const [selectedRiderByOrder, setSelectedRiderByOrder] = useState<Record<number, string>>({});
  const [pendingConfirm, setPendingConfirm] = useState<PendingOrderConfirm | null>(null);
  const [confirmError, setConfirmError] = useState("");

  const refreshingRef = useRef(false);
  const refreshEpochRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);

  const loadDashboard = useCallback(
    async ({
      signal,
      silent = false,
      force = false,
    }: { signal?: AbortSignal; silent?: boolean; force?: boolean } = {}) => {
      if (silent && refreshingRef.current && !force) {
        return;
      }

      refreshAbortRef.current?.abort();
      const controller = new AbortController();
      refreshAbortRef.current = controller;
      const forwardAbort = () => controller.abort();
      signal?.addEventListener("abort", forwardAbort, { once: true });

      const requestEpoch = ++refreshEpochRef.current;

      if (silent) {
        refreshingRef.current = true;
        setRefreshing(true);
      } else {
        setLoading(true);
        setBackendNotice("");
        setErrorMsg("");
      }

      const res = await getPharmacyDashboardOverview(controller.signal);
      signal?.removeEventListener("abort", forwardAbort);

      if (controller.signal.aborted || requestEpoch < refreshEpochRef.current) {
        if (requestEpoch >= refreshEpochRef.current) {
          refreshingRef.current = false;
          setRefreshing(false);
          if (!silent) setLoading(false);
        }
        return;
      }

      refreshingRef.current = false;
      setRefreshing(false);
      if (!silent) {
        setLoading(false);
      }

      if (!res.ok) {
        if (res.unauthorized) {
          router.push("/login?redirect=/pharmacy-dashboard");
          return;
        }
        if (res.backendPending) {
          setBackendNotice(res.message);
          return;
        }
        setErrorMsg(res.message);
        return;
      }

      setPharmacy(res.data.pharmacy || null);
      setMedicines(res.data.medicines || []);
      setOrders(res.data.orders || []);
      setRiders(res.data.riders || []);
    },
    [router]
  );

  useEffect(() => {
    return () => {
      refreshAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!authorized || loading) return;

    const runPoll = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (savingMed || updatingOrderId !== null || pendingConfirm) {
        return;
      }
      void loadDashboard({ silent: true });
    };

    const interval = setInterval(runPoll, 30000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        runPoll();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [authorized, loading, loadDashboard, pendingConfirm, savingMed, updatingOrderId]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      const rawUser =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;

      if (!token || !rawUser) {
        router.push("/login?redirect=/pharmacy-dashboard");
        return;
      }

      try {
        const parsed = JSON.parse(rawUser) as { role?: string };
        if (String(parsed.role || "").toLowerCase() !== "pharmacy") {
          setAuthorized(false);
          setLoading(false);
          return;
        }
        setAuthorized(true);
        void loadDashboard({ signal: controller.signal });
      } catch {
        router.push("/login");
      }
    });
    return () => controller.abort();
  }, [loadDashboard, router]);

  const handleSaveMedicine = async (e: FormEvent) => {
    e.preventDefault();
    setStatusMessage("");
    setErrorMsg("");

    setSavingMed(true);
    const res = await upsertPharmacyMedicine({
      ...(editingMedId ? { id: editingMedId } : {}),
      medicine_name: medName.trim(),
      generic_name: genericName.trim() || undefined,
      manufacturer: manufacturer.trim() || undefined,
      strength: strength.trim() || undefined,
      dosage_form: dosageForm.trim() || undefined,
      unit_price_pkr: Math.max(0, Number(pricePkr) || 0),
      stock_quantity: Math.max(0, Number(stockQty) || 0),
      requires_prescription: requiresRx,
      is_active: medIsActive,
    });
    setSavingMed(false);

    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }

    setEditingMedId(null);
    setMedName("");
    setGenericName("");
    setManufacturer("");
    setStrength("");
    setPricePkr("");
    setStockQty("");
    setMedIsActive(true);
    setStatusMessage(res.data.message || "Medicine catalog updated.");
    void loadDashboard({ silent: true, force: true });
  };

  const handleToggleMedicineActive = async (med: PharmacyMedicineListing) => {
    setErrorMsg("");
    setStatusMessage("");
    const nextActive = !(med.is_active ?? true);
    const res = await upsertPharmacyMedicine({
      id: med.id,
      medicine_name: med.medicine_name,
      generic_name: med.generic_name || undefined,
      manufacturer: med.manufacturer || undefined,
      strength: med.strength || undefined,
      dosage_form: med.dosage_form || undefined,
      unit_price_pkr: med.unit_price_pkr,
      stock_quantity: med.stock_quantity,
      requires_prescription: Boolean(med.requires_prescription),
      is_active: nextActive,
    });
    if (!res.ok) {
      setErrorMsg(res.message);
      return;
    }
    setStatusMessage(
      nextActive
        ? `${med.medicine_name} reactivated in catalog.`
        : `${med.medicine_name} deactivated from public catalog.`
    );
    void loadDashboard({ silent: true, force: true });
  };

  const handleOrderAction = async (
    orderId: number,
    payload: { status?: PharmacyOrderStatus; rider_id?: number | null }
  ): Promise<{ ok: boolean; message?: string }> => {
    if (updatingOrderId !== null) {
      return { ok: false, message: "Another order update is already in progress." };
    }
    setErrorMsg("");
    setStatusMessage("");
    setUpdatingOrderId(orderId);
    const res = await updatePharmacyOrderAction(orderId, payload);
    setUpdatingOrderId(null);
    if (!res.ok) {
      setErrorMsg(res.message);
      return { ok: false, message: res.message };
    }
    if (payload.rider_id) {
      setSelectedRiderByOrder((prev) => {
        if (!(orderId in prev)) return prev;
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
    }
    setStatusMessage(res.data.message || "Order updated.");
    await loadDashboard({ silent: true, force: true });
    return { ok: true };
  };

  const handleConfirmOrderAction = async () => {
    if (!pendingConfirm || updatingOrderId !== null) return;
    setConfirmError("");
    const result = await handleOrderAction(pendingConfirm.orderId, pendingConfirm.payload);
    if (!result.ok) {
      setConfirmError(result.message || "Unable to complete order action.");
      return;
    }
    setPendingConfirm(null);
  };

  const isPharmacyApproved = pharmacy?.verification_status === "approved";

  if (!loading && !authorized) {
    return (
      <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B]">
        <MarketplaceNavbar />
        <div className="max-w-xl mx-auto px-4 py-12">
          <div className="rounded-3xl border border-amber-200 bg-white p-8 text-center space-y-4">
            <h1 className="text-xl font-black text-slate-900">Pharmacy Account Required</h1>
            <p className="text-xs sm:text-sm text-slate-600">
              This portal is restricted to verified Peshawar Pharmacy accounts.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link href="/pharmacy/register" className="rounded-xl bg-[#0F766E] px-4 py-2.5 text-xs font-bold text-white">
                Register Pharmacy
              </Link>
              <Link href="/login" className="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700">
                Sign In
              </Link>
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      <MarketplaceNavbar />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <section className="rounded-3xl bg-gradient-to-br from-[#0F766E] to-[#115E59] p-6 sm:p-8 text-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-teal-100">
              Doctor Markaz Pharmacy Partner Portal
            </p>
            <h1 className="text-2xl sm:text-3xl font-black mt-1">
              {pharmacy?.pharmacy_name || "Pharmacy Management Dashboard"}
            </h1>
            <p className="text-xs sm:text-sm text-teal-100 mt-1">
              Manage medicine inventory, prices, stock, orders, and delivery rider assignments. Prescriptions are strictly read-only.
            </p>
          </div>
          <span className="inline-flex rounded-full bg-white/15 border border-white/30 px-3.5 py-1.5 text-xs font-bold uppercase">
            Status: {loading ? "Loading..." : pharmacy?.verification_status || "Pending"}
          </span>
        </section>

        {loading && (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
            <p className="text-xs font-semibold text-slate-600">Loading pharmacy dashboard...</p>
          </div>
        )}

        {backendNotice && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-xs sm:text-sm text-amber-950 space-y-1">
            <p className="font-extrabold">Pharmacy Dashboard Backend Endpoints Pending</p>
            <p>{backendNotice}</p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
            {errorMsg}
          </div>
        )}

        {statusMessage && (
          <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-800">
            {statusMessage}
          </div>
        )}

        {pharmacy && pharmacy.verification_status !== "approved" && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3.5 text-xs sm:text-sm font-semibold text-amber-900 space-y-1">
            <p>
              Admin verification is currently <strong>{pharmacy.verification_status}</strong>. Publishing medicine stock or fulfilling orders unlocks once Doctor Markaz Admin approves your pharmacy license.
            </p>
            {pharmacy.verification_reason && (
              <p className="text-xs text-amber-800">
                <strong>Admin Reason:</strong> {pharmacy.verification_reason}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between border-b border-slate-200 gap-4">
          <div className="flex flex-wrap gap-4">
            <button
              type="button"
              onClick={() => setActiveTab("inventory")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "inventory"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Medicines &amp; Stock ({medicines.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("orders")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "orders"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Orders &amp; Delivery ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("support")}
              className={`pb-3 px-2 text-sm font-bold border-b-2 cursor-pointer ${
                activeTab === "support"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500"
              }`}
            >
              Complaints &amp; Support
            </button>
          </div>

          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadDashboard({ silent: true })}
            className="mb-2 inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
          >
            {refreshing && (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-[#0F766E]" />
            )}
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
        </div>

        {!loading && activeTab === "inventory" && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <form
              onSubmit={handleSaveMedicine}
              className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
            >
              <h2 className="text-base font-extrabold text-slate-900">
                {editingMedId ? "Edit Medicine Listing" : "Add Medicine Listing"}
              </h2>
              <input
                type="text"
                required
                aria-label="Medicine Name"
                value={medName}
                onChange={(e) => setMedName(e.target.value)}
                placeholder="Medicine Name *"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <input
                type="text"
                aria-label="Generic or Formula"
                value={genericName}
                onChange={(e) => setGenericName(e.target.value)}
                placeholder="Generic / Formula"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <input
                type="text"
                aria-label="Manufacturer"
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                placeholder="Manufacturer (Optional)"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  aria-label="Strength"
                  value={strength}
                  onChange={(e) => setStrength(e.target.value)}
                  placeholder="Strength (500mg)"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
                <input
                  type="text"
                  aria-label="Dosage Form"
                  value={dosageForm}
                  onChange={(e) => setDosageForm(e.target.value)}
                  placeholder="Form (Tablet/Syrup)"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  required
                  min={0.01}
                  step="0.01"
                  aria-label="Price in PKR"
                  value={pricePkr}
                  onChange={(e) => setPricePkr(e.target.value)}
                  placeholder="Price (PKR) *"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
                <input
                  type="number"
                  required
                  min={0}
                  aria-label="Stock Quantity"
                  value={stockQty}
                  onChange={(e) => setStockQty(e.target.value)}
                  placeholder="Stock Qty *"
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs sm:text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={requiresRx}
                    onChange={(e) => setRequiresRx(e.target.checked)}
                  />
                  <span>Prescription Required</span>
                </label>
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={medIsActive}
                    onChange={(e) => setMedIsActive(e.target.checked)}
                  />
                  <span>Active in Public Catalog</span>
                </label>
              </div>
              <div className="flex gap-2">
                {editingMedId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMedId(null);
                      setMedName("");
                      setGenericName("");
                      setManufacturer("");
                      setStrength("");
                      setDosageForm("Tablet");
                      setPricePkr("");
                      setStockQty("");
                      setRequiresRx(true);
                      setMedIsActive(true);
                    }}
                    className="rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-bold text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={savingMed || !isPharmacyApproved}
                  className="flex-1 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  {savingMed
                    ? "Saving..."
                    : editingMedId
                      ? "Update Medicine"
                      : "Save Medicine Listing"}
                </button>
              </div>
            </form>

            <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-base font-extrabold text-slate-900 mb-3">
                Current Medicine Catalog
              </h2>
              {medicines.length === 0 ? (
                <p className="text-xs sm:text-sm text-slate-500">
                  No medicine listings loaded.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {medicines.map((med) => (
                    <div
                      key={med.id}
                      className="rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900">
                          {med.medicine_name} {med.strength ? `(${med.strength})` : ""}
                          {med.is_active === false && (
                            <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                              Inactive
                            </span>
                          )}
                        </p>
                        <p className="text-slate-500">
                          Stock: {med.stock_quantity} units
                          {med.manufacturer ? ` • ${med.manufacturer}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-black text-[#0F766E]">
                          {formatCurrencyPkr(med.unit_price_pkr)}
                        </span>
                        <button
                          type="button"
                          disabled={!isPharmacyApproved}
                          onClick={() => {
                            setEditingMedId(med.id);
                            setMedName(med.medicine_name);
                            setGenericName(med.generic_name || "");
                            setManufacturer(med.manufacturer || "");
                            setStrength(med.strength || "");
                            setDosageForm(med.dosage_form || "Tablet");
                            setPricePkr(String(med.unit_price_pkr));
                            setStockQty(String(med.stock_quantity));
                            setRequiresRx(Boolean(med.requires_prescription));
                            setMedIsActive(med.is_active !== false);
                          }}
                          className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={!isPharmacyApproved}
                          onClick={() => void handleToggleMedicineActive(med)}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold cursor-pointer disabled:opacity-50 ${
                            med.is_active === false
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {med.is_active === false ? "Reactivate" : "Deactivate"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {!loading && activeTab === "orders" && (
          <div className="space-y-4">
            {orders.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <p className="text-base font-bold text-slate-800">No pharmacy orders yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Patient medicine delivery and pickup orders will appear here once active.
                </p>
              </div>
            ) : (
              orders.map((order) => {
                const isTerminal =
                  order.status === "delivered" ||
                  order.status === "cancelled" ||
                  order.status === "rejected";
                const busy = updatingOrderId !== null || !isPharmacyApproved;
                const selectedRiderValue =
                  selectedRiderByOrder[order.id] ??
                  (order.assigned_rider_id ? String(order.assigned_rider_id) : "");
                const chosenRiderId = Number(selectedRiderValue || 0);
                const hasExistingRider = Boolean(order.assigned_rider_id);
                const orderLabel = `#${order.order_reference || order.id}`;
                const approvedRiders = riders.filter((r) => r.verification_status === "approved");
                const currentRiderUnavailable =
                  Boolean(order.assigned_rider_id) &&
                  !approvedRiders.some((r) => r.id === Number(order.assigned_rider_id));
                const canAccept = order.status === "pending";
                const canPrepare = order.status === "pending" || order.status === "accepted";
                const canAssignRider =
                  order.fulfillment_mode === "home_delivery" &&
                  !isTerminal &&
                  order.status !== "out_for_delivery";
                const canOutForDelivery =
                  order.fulfillment_mode === "home_delivery" &&
                  (order.status === "accepted" ||
                    order.status === "preparing" ||
                    order.status === "rider_assigned");
                const canMarkDelivered =
                  order.status === "accepted" ||
                  order.status === "preparing" ||
                  order.status === "rider_assigned" ||
                  order.status === "out_for_delivery";
                const canReject =
                  order.status === "pending" ||
                  order.status === "accepted" ||
                  order.status === "preparing";

                return (
                  <article
                    key={order.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                          Order #{order.order_reference || order.id} • {order.patient_name || "Patient"}
                        </h3>
                        <p className="text-xs text-slate-600">
                          Subtotal: {formatCurrencyPkr(order.subtotal_pkr)} • Delivery:{" "}
                          {formatCurrencyPkr(order.delivery_fee_pkr)} • Total:{" "}
                          <strong>{formatCurrencyPkr(order.total_pkr)}</strong> •{" "}
                          <span className="capitalize">
                            {order.fulfillment_mode.replace("_", " ")}
                          </span>
                          {order.prescription_id
                            ? ` • Linked Rx #${order.prescription_id} (Read-Only)`
                            : ""}
                        </p>
                        {order.fulfillment_mode === "home_delivery" && order.delivery_address && (
                          <p className="text-xs text-slate-700">
                            <strong>Delivery Address:</strong> {order.delivery_address}
                          </p>
                        )}
                        {order.assigned_rider_name && (
                          <p className="text-xs text-[#0F766E] font-semibold">
                            Assigned Rider: {order.assigned_rider_name}
                            {order.assigned_rider_phone ? ` (${order.assigned_rider_phone})` : ""}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-slate-100 border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 uppercase">
                          {order.payment_method.replace(/_/g, " ")} • Payment: {order.payment_status}
                        </span>
                        <span className="rounded-full bg-teal-50 border border-teal-200 px-3 py-1 text-xs font-bold text-[#0F766E] uppercase">
                          {order.status.replace(/_/g, " ")}
                        </span>
                      </div>
                    </div>

                    {/* Ordered Medicines Breakdown */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Ordered Medicines ({Array.isArray(order.items) ? order.items.length : 0})
                      </p>
                      {Array.isArray(order.items) && order.items.length > 0 ? (
                        <ul className="divide-y divide-slate-200/80 text-xs">
                          {order.items.map((item, idx) => (
                            <li
                              key={`${order.id}-item-${item.id ?? idx}`}
                              className="py-1 flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="font-semibold text-slate-800">
                                {item.medicine_name}
                                {item.strength ? ` (${item.strength})` : ""} × {item.quantity}
                              </span>
                              <span className="text-slate-600 font-bold">
                                {formatCurrencyPkr(item.unit_price_pkr)} each •{" "}
                                {formatCurrencyPkr(
                                  item.line_total_pkr ?? item.unit_price_pkr * item.quantity
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-slate-500">No medicine item lines attached.</p>
                      )}
                    </div>

                    {!isTerminal && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {canAccept && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleOrderAction(order.id, { status: "accepted" })}
                            className="rounded-lg bg-[#0F766E] px-3 py-1.5 text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                          >
                            Accept Order
                          </button>
                        )}
                        {canPrepare && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleOrderAction(order.id, { status: "preparing" })}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-50"
                          >
                            Mark Preparing
                          </button>
                        )}
                        {canOutForDelivery && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleOrderAction(order.id, { status: "out_for_delivery" })
                            }
                            className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-800 cursor-pointer disabled:opacity-50"
                          >
                            Out for Delivery
                          </button>
                        )}
                        {canMarkDelivered && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmError("");
                              setPendingConfirm({
                                orderId: order.id,
                                title: `Mark Order ${orderLabel} Delivered?`,
                                message: `Confirm marking order ${orderLabel} for ${order.patient_name || "patient"} as delivered. This finalizes the order and stops live delivery tracking.`,
                                confirmLabel: "Mark Delivered",
                                loadingLabel: "Updating...",
                                variant: "warning",
                                payload: { status: "delivered" },
                              });
                            }}
                            className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 cursor-pointer disabled:opacity-50"
                          >
                            Mark Delivered
                          </button>
                        )}
                        {canReject && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmError("");
                              setPendingConfirm({
                                orderId: order.id,
                                title: `Reject Order ${orderLabel}?`,
                                message: `Confirm rejecting order ${orderLabel} for ${order.patient_name || "patient"}. Medicine stock will be restored and the order cannot be reopened.`,
                                confirmLabel: "Reject Order",
                                loadingLabel: "Rejecting...",
                                variant: "destructive",
                                payload: { status: "rejected" },
                              });
                            }}
                            className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-bold text-rose-700 cursor-pointer disabled:opacity-50"
                          >
                            Reject
                          </button>
                        )}
                        {canAssignRider && (
                          <div className="flex items-center gap-2">
                            <select
                              value={selectedRiderValue}
                              disabled={busy}
                              onChange={(e) =>
                                setSelectedRiderByOrder((prev) => ({
                                  ...prev,
                                  [order.id]: e.target.value,
                                }))
                              }
                              aria-label={`Assign rider for order ${order.id}`}
                              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs disabled:opacity-50"
                            >
                              <option value="">Select Verified Rider</option>
                              {currentRiderUnavailable && order.assigned_rider_id && (
                                <option value={order.assigned_rider_id} disabled>
                                  {order.assigned_rider_name || `Rider #${order.assigned_rider_id}`} (Current — Unavailable)
                                </option>
                              )}
                              {approvedRiders.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.full_name} ({r.vehicle_type})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (chosenRiderId <= 0) {
                                  setErrorMsg("Please select a verified rider before assigning.");
                                  return;
                                }
                                if (
                                  hasExistingRider &&
                                  chosenRiderId === Number(order.assigned_rider_id)
                                ) {
                                  setErrorMsg(
                                    `Order ${orderLabel} is already assigned to ${order.assigned_rider_name || "this rider"}. Select a different rider to reassign.`
                                  );
                                  return;
                                }
                                const nextRider = approvedRiders.find((r) => r.id === chosenRiderId);
                                if (hasExistingRider) {
                                  setConfirmError("");
                                  setPendingConfirm({
                                    orderId: order.id,
                                    title: `Reassign Rider for Order ${orderLabel}?`,
                                    message: `Reassign order ${orderLabel} from ${order.assigned_rider_name || "the current rider"} to ${nextRider?.full_name || "the selected rider"}? Previous rider GPS coordinates and acceptance status will be reset.`,
                                    confirmLabel: "Reassign Rider",
                                    loadingLabel: "Reassigning...",
                                    variant: "warning",
                                    payload: {
                                      status: "rider_assigned",
                                      rider_id: chosenRiderId,
                                    },
                                  });
                                  return;
                                }
                                void handleOrderAction(order.id, {
                                  status: "rider_assigned",
                                  rider_id: chosenRiderId,
                                });
                              }}
                              className="rounded-lg border border-[#0F766E] px-3 py-1.5 text-xs font-bold text-[#0F766E] cursor-pointer disabled:opacity-50"
                            >
                              {hasExistingRider ? "Reassign Rider" : "Assign Rider"}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>
        )}

        {!loading && activeTab === "support" && (
          <MarketplaceComplaintSection
            actorRole="pharmacy"
            idPrefix="pharm-cmp"
            title="Report an Order or Delivery Rider Issue"
            subtitle="Submit a service dispute or rider escalation regarding your pharmacy orders for Doctor Markaz Admin review."
            referenceHints={orders.slice(0, 5).map((ord) => ({
              label: `Order ${ord.order_reference || ord.id}`,
              targetType: "order" as const,
              targetId: ord.id,
            }))}
            onUnauthorized={() => router.push("/login?redirect=/pharmacy-dashboard")}
          />
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || ""}
        message={pendingConfirm?.message || ""}
        confirmLabel={pendingConfirm?.confirmLabel || "Confirm"}
        loadingLabel={pendingConfirm?.loadingLabel || "Updating..."}
        variant={pendingConfirm?.variant || "default"}
        loading={pendingConfirm ? updatingOrderId === pendingConfirm.orderId : false}
        error={confirmError}
        onConfirm={handleConfirmOrderAction}
        onCancel={() => {
          if (updatingOrderId !== null) return;
          setConfirmError("");
          setPendingConfirm(null);
        }}
      />
    </main>
  );
}
