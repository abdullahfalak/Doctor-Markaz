"use client";

import { FormEvent, Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { formatCurrencyPkr } from "@/lib/api";
import {
  getPatientPrescription,
  listPatientPrescriptions,
  type Prescription,
} from "@/lib/clinicalApi";
import {
  fetchPeshawarAreas,
  getPatientDeliveryLocation,
  listPublicPharmacies,
  placePharmacyOrder,
  type Coordinates,
  type PeshawarAreaOption,
  type PharmacyMedicineListing,
  type PharmacyPartner,
} from "@/lib/marketplaceApi";
import { LocationPinMap } from "@/components/LocationPinMap";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";

function PharmacyMarketplaceContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialSearch = searchParams.get("search") || "";
  const rxIdParam = Number(searchParams.get("rxId") || 0) || null;

  const [areas, setAreas] = useState<PeshawarAreaOption[]>([]);
  const [selectedArea, setSelectedArea] = useState("");
  const [searchTerm, setSearchTerm] = useState(initialSearch);

  const [pharmacies, setPharmacies] = useState<PharmacyPartner[]>([]);
  const [medicines, setMedicines] = useState<PharmacyMedicineListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [backendNotice, setBackendNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // Optional / required read-only linked doctor prescription
  const [linkedPrescription, setLinkedPrescription] = useState<Prescription | null>(null);
  const [patientPrescriptions, setPatientPrescriptions] = useState<Prescription[]>([]);
  const [hasPatientSession, setHasPatientSession] = useState(false);
  const [selectedPrescriptionId, setSelectedPrescriptionId] = useState<string>(
    rxIdParam ? String(rxIdParam) : ""
  );
  const [prescriptionNotice, setPrescriptionNotice] = useState("");

  // Selected medicine cart (single pharmacy per order for clear fulfillment)
  const [cartItems, setCartItems] = useState<
    Array<{ listing: PharmacyMedicineListing; quantity: number }>
  >([]);
  const [fulfillmentMode, setFulfillmentMode] = useState<"home_delivery" | "pickup">(
    "home_delivery"
  );
  const [paymentMethod, setPaymentMethod] = useState<
    "cash_on_delivery" | "easypaisa" | "jazzcash" | "bank_transfer"
  >("cash_on_delivery");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryCoords, setDeliveryCoords] = useState<Coordinates | null>(null);
  const [locationConsent, setLocationConsent] = useState(false);

  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderNotice, setOrderNotice] = useState<{
    tone: "error" | "info" | "success";
    text: string;
  } | null>(null);

  const loadMarketplace = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setErrorMsg("");
    setBackendNotice("");

    const [areasRes, pharmRes] = await Promise.all([
      fetchPeshawarAreas(signal),
      listPublicPharmacies({
        area: selectedArea || undefined,
        search: searchTerm.trim() || undefined,
        signal,
      }),
    ]);

    if (signal?.aborted) return;

    if (areasRes.ok) {
      setAreas(areasRes.data.areas || []);
    }

    setLoading(false);
    if (!pharmRes.ok) {
      if (pharmRes.backendPending) {
        setBackendNotice(pharmRes.message);
        setPharmacies([]);
        setMedicines([]);
        return;
      }
      setErrorMsg(pharmRes.message);
      return;
    }

    setPharmacies(pharmRes.data.pharmacies || []);
    setMedicines(pharmRes.data.medicines || []);
  }, [selectedArea, searchTerm]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => loadMarketplace(controller.signal));
    return () => controller.abort();
  }, [loadMarketplace]);

  useEffect(() => {
    const token =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    const rawUser =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;
    if (!token) return;

    let isPatient = false;
    try {
      const parsed = rawUser ? (JSON.parse(rawUser) as { role?: string }) : null;
      isPatient = !parsed?.role || String(parsed.role).toLowerCase() === "patient";
    } catch {
      isPatient = false;
    }
    if (!isPatient) return;
    void Promise.resolve().then(() => setHasPatientSession(true));

    const controller = new AbortController();

    void listPatientPrescriptions({
      familyMemberScope: "all",
      limit: 50,
      offset: 0,
      signal: controller.signal,
    }).then((res) => {
      if (controller.signal.aborted) return;
      if (res.ok) {
        const eligible = (res.data.prescriptions || []).filter(
          (rx) => rx.status === "issued" || rx.status === "amended"
        );
        setPatientPrescriptions(eligible);
      } else if (!res.aborted && !res.unauthorized) {
        setPrescriptionNotice((prev) => prev || res.message);
      }
    });

    void getPatientDeliveryLocation(controller.signal).then((res) => {
      if (controller.signal.aborted || !res.ok || !res.data.preference) return;
      const pref = res.data.preference;
      if (pref.address) {
        setDeliveryAddress((prev) => prev || pref.address || "");
      }
      if (pref.consent_granted && pref.latitude !== null && pref.longitude !== null) {
        setDeliveryCoords((prev) =>
          prev || { latitude: Number(pref.latitude), longitude: Number(pref.longitude) }
        );
        setLocationConsent(true);
      }
    });

    if (rxIdParam) {
      void getPatientPrescription(rxIdParam, controller.signal).then((res) => {
        if (controller.signal.aborted) return;
        if (!res.ok) {
          if (!res.aborted) {
            setPrescriptionNotice(res.message || `Unable to load linked Prescription #${rxIdParam}.`);
            setLinkedPrescription(null);
            setSelectedPrescriptionId("");
          }
          return;
        }
        const rx = res.data.prescription;
        if (rx.status === "voided") {
          setPrescriptionNotice(
            `Prescription #${rx.id} is voided and cannot be used for medicine orders.`
          );
          setLinkedPrescription(null);
          setSelectedPrescriptionId("");
          return;
        }
        setPrescriptionNotice("");
        setLinkedPrescription(rx);
        setSelectedPrescriptionId(String(rx.id));
      });
    }

    return () => controller.abort();
  }, [rxIdParam]);

  const activeLinkedPrescription =
    selectedPrescriptionId && Number(selectedPrescriptionId) > 0
      ? patientPrescriptions.find((p) => Number(p.id) === Number(selectedPrescriptionId)) ||
        (linkedPrescription && Number(linkedPrescription.id) === Number(selectedPrescriptionId)
          ? linkedPrescription
          : null)
      : null;

  const getMaxOrderableQuantity = useCallback((listing: PharmacyMedicineListing): number => {
    const stock = Number(listing.stock_quantity || 0);
    if (!listing.in_stock || !Number.isFinite(stock) || stock <= 0) {
      return 0;
    }
    return Math.min(20, Math.floor(stock));
  }, []);

  const handleAddToCart = (listing: PharmacyMedicineListing) => {
    setOrderNotice(null);
    const liveListing = medicines.find((m) => m.id === listing.id) || listing;
    const maxQty = getMaxOrderableQuantity(liveListing);
    if (maxQty <= 0) {
      setOrderNotice({
        tone: "error",
        text: `${liveListing.medicine_name} is currently out of stock.`,
      });
      return;
    }

    const otherPharmacy = cartItems.find(
      (entry) => entry.listing.pharmacy_id !== liveListing.pharmacy_id
    );
    if (otherPharmacy) {
      setOrderNotice({
        tone: "info",
        text: `Cart switched to ${liveListing.pharmacy_name} (each order is fulfilled by one pharmacy).`,
      });
      setCartItems([{ listing: liveListing, quantity: 1 }]);
      return;
    }

    const existing = cartItems.find((entry) => entry.listing.id === liveListing.id);
    if (existing) {
      if (existing.quantity >= maxQty) {
        setOrderNotice({
          tone: "info",
          text: `Maximum available order quantity (${maxQty}) reached for ${liveListing.medicine_name}.`,
        });
        return;
      }
      setCartItems((prev) =>
        prev.map((entry) =>
          entry.listing.id === liveListing.id
            ? {
                listing: liveListing,
                quantity: Math.min(maxQty, entry.quantity + 1),
              }
            : entry
        )
      );
      return;
    }

    setCartItems((prev) => [...prev, { listing: liveListing, quantity: 1 }]);
  };

  const handleUpdateQty = (listingId: number, nextQty: number) => {
    setOrderNotice(null);
    if (nextQty <= 0) {
      setCartItems((prev) => prev.filter((item) => item.listing.id !== listingId));
      return;
    }
    const current = cartItems.find((item) => item.listing.id === listingId);
    if (!current) return;
    const liveListing = medicines.find((m) => m.id === listingId) || current.listing;
    const maxQty = getMaxOrderableQuantity(liveListing);
    if (maxQty <= 0) {
      setCartItems((prev) => prev.filter((item) => item.listing.id !== listingId));
      setOrderNotice({
        tone: "error",
        text: `${liveListing.medicine_name} is no longer in stock and was removed from your cart.`,
      });
      return;
    }
    const clampedQty = Math.min(maxQty, nextQty);
    if (nextQty > maxQty) {
      setOrderNotice({
        tone: "info",
        text: `Only ${maxQty} unit(s) available to order for ${liveListing.medicine_name}.`,
      });
    }
    setCartItems((prev) =>
      prev.map((item) =>
        item.listing.id === listingId
          ? { listing: liveListing, quantity: clampedQty }
          : item
      )
    );
  };

  const selectedPharmacy =
    cartItems.length > 0
      ? pharmacies.find((p) => p.id === cartItems[0].listing.pharmacy_id) || null
      : null;
  const homeDeliverySupported =
    cartItems.length > 0
      ? Boolean(selectedPharmacy?.delivery_available ?? cartItems[0].listing.delivery_available)
      : true;
  const effectiveFulfillmentMode = !homeDeliverySupported ? "pickup" : fulfillmentMode;
  const subtotalPkr = cartItems.reduce(
    (sum, item) => sum + item.listing.unit_price_pkr * item.quantity,
    0
  );
  const deliveryFeePkr =
    effectiveFulfillmentMode === "home_delivery" && cartItems.length > 0
      ? selectedPharmacy?.delivery_fee_pkr ?? cartItems[0].listing.delivery_fee_pkr ?? 0
      : 0;

  const requiresPrescription = cartItems.some(
    (entry) => Boolean(entry.listing.requires_prescription)
  );
  const attachedPrescriptionId =
    selectedPrescriptionId && Number(selectedPrescriptionId) > 0
      ? Number(selectedPrescriptionId)
      : linkedPrescription?.id ?? null;

  const buildLoginRedirectHref = useCallback(() => {
    const qs = new URLSearchParams();
    const activeSearch = searchTerm.trim();
    if (activeSearch) {
      qs.set("search", activeSearch);
    }
    const activeRxId = attachedPrescriptionId || rxIdParam;
    if (activeRxId && activeRxId > 0) {
      qs.set("rxId", String(activeRxId));
    }
    const query = qs.toString();
    return `/login?redirect=${encodeURIComponent(`/pharmacies${query ? `?${query}` : ""}`)}`;
  }, [attachedPrescriptionId, rxIdParam, searchTerm]);

  const handlePlaceOrder = async (e: FormEvent) => {
    e.preventDefault();
    setOrderNotice(null);

    const token =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    if (!token) {
      router.push(buildLoginRedirectHref());
      return;
    }

    if (cartItems.length === 0) {
      setOrderNotice({ tone: "error", text: "Select at least one medicine listing first." });
      return;
    }

    const stockIssues: string[] = [];
    for (const entry of cartItems) {
      const liveListing = medicines.find((m) => m.id === entry.listing.id) || entry.listing;
      const maxQty = getMaxOrderableQuantity(liveListing);
      if (maxQty <= 0) {
        stockIssues.push(`${liveListing.medicine_name} (out of stock)`);
      } else if (entry.quantity > maxQty) {
        stockIssues.push(`${liveListing.medicine_name} (requested ${entry.quantity}, max ${maxQty})`);
      }
    }
    if (stockIssues.length > 0) {
      setOrderNotice({
        tone: "error",
        text: `Cannot place order because selected quantities exceed current stock: ${stockIssues.join("; ")}. Adjust your cart and try again.`,
      });
      return;
    }

    if (requiresPrescription && !attachedPrescriptionId) {
      setOrderNotice({
        tone: "error",
        text: "One or more selected medicines require an active doctor prescription. Select a valid prescription below before placing your order.",
      });
      return;
    }

    if (effectiveFulfillmentMode === "home_delivery" && deliveryAddress.trim().length < 5) {
      setOrderNotice({
        tone: "error",
        text: "Please enter a Peshawar delivery address for home delivery.",
      });
      return;
    }

    setSubmittingOrder(true);
    const res = await placePharmacyOrder({
      pharmacy_id: cartItems[0].listing.pharmacy_id,
      prescription_id: attachedPrescriptionId,
      fulfillment_mode: effectiveFulfillmentMode,
      delivery_address:
        effectiveFulfillmentMode === "home_delivery" ? deliveryAddress.trim() : undefined,
      delivery_latitude:
        effectiveFulfillmentMode === "home_delivery" && locationConsent && deliveryCoords
          ? deliveryCoords.latitude
          : null,
      delivery_longitude:
        effectiveFulfillmentMode === "home_delivery" && locationConsent && deliveryCoords
          ? deliveryCoords.longitude
          : null,
      location_sharing_enabled:
        effectiveFulfillmentMode === "home_delivery" &&
        locationConsent &&
        Boolean(deliveryCoords),
      payment_method: paymentMethod,
      items: cartItems.map((entry) => ({
        medicine_listing_id: entry.listing.id,
        quantity: entry.quantity,
      })),
    });
    setSubmittingOrder(false);

    if (!res.ok) {
      if (res.unauthorized) {
        router.push(buildLoginRedirectHref());
        return;
      }
      setOrderNotice({
        tone: res.backendPending ? "info" : "error",
        text: res.message,
      });
      return;
    }

    setCartItems([]);
    setOrderNotice({
      tone: "success",
      text: res.data.message || "Pharmacy order placed successfully.",
    });
  };

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      <MarketplaceNavbar />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {/* Hero / Search Header */}
        <section className="rounded-3xl bg-gradient-to-br from-[#0F766E] to-[#115E59] p-6 sm:p-8 text-white shadow-lg">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider">
                Peshawar Pharmacy Marketplace
              </span>
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
                Compare Medicines Across Verified Peshawar Pharmacies
              </h1>
              <p className="text-xs sm:text-sm text-teal-100">
                Search medicine prices, live stock, and Peshawar home delivery options from admin-verified pharmacy partners. Doctor prescriptions remain strictly read-only.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5 shrink-0">
              <Link
                href="/pharmacy/register"
                className="inline-flex items-center justify-center rounded-xl bg-white text-[#0F766E] hover:bg-teal-50 px-4 py-2.5 text-xs sm:text-sm font-bold shadow-sm min-h-[42px]"
              >
                Register Your Pharmacy
              </Link>
              <Link
                href="/pharmacy-dashboard"
                className="inline-flex items-center justify-center rounded-xl border border-white/40 bg-white/10 hover:bg-white/20 px-4 py-2.5 text-xs sm:text-sm font-bold text-white min-h-[42px]"
              >
                Pharmacy Dashboard
              </Link>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="pharm-search-input" className="sr-only">
                Search medicine name or generic
              </label>
              <input
                id="pharm-search-input"
                name="medicineSearch"
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search medicine name or generic (e.g., Paracetamol, Augmentin)"
                className="w-full rounded-xl bg-white text-slate-900 px-4 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-200"
              />
            </div>
            <div>
              <label htmlFor="pharm-area-select" className="sr-only">
                Filter by Peshawar area
              </label>
              <select
                id="pharm-area-select"
                name="peshawarArea"
                value={selectedArea}
                onChange={(e) => setSelectedArea(e.target.value)}
                className="w-full rounded-xl bg-white text-slate-900 px-3.5 py-3 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-teal-200"
              >
                <option value="">All Peshawar Areas</option>
                {areas.map((area) => (
                  <option key={area.id} value={area.name}>
                    {area.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {prescriptionNotice && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800"
          >
            {prescriptionNotice}
          </div>
        )}

        {/* Read-only Linked Prescription Reference */}
        {activeLinkedPrescription && (
          <section className="rounded-2xl border border-teal-200 bg-teal-50/70 p-4 sm:p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs sm:text-sm font-extrabold text-[#0F766E]">
                Linked Original Prescription #{activeLinkedPrescription.id} (Read-Only Reference)
              </p>
              <span className="rounded-full bg-white border border-teal-200 px-2.5 py-0.5 text-[10px] font-bold text-[#0F766E]">
                Cannot be modified by pharmacy
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {(activeLinkedPrescription.items || []).map((item, idx) => (
                <button
                  key={`rx-med-${idx}`}
                  type="button"
                  onClick={() => setSearchTerm(item.medicine_name)}
                  className="rounded-xl border border-teal-300 bg-white hover:bg-teal-100/60 px-3 py-1.5 text-xs font-bold text-slate-800 cursor-pointer"
                >
                  Search: {item.medicine_name} ({item.dosage})
                </button>
              ))}
            </div>
          </section>
        )}

        {backendNotice && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-xs sm:text-sm text-amber-950 space-y-1">
            <p className="font-extrabold">Pharmacy Marketplace Backend Integration Pending</p>
            <p>{backendNotice}</p>
            <p className="text-xs text-amber-800">
              No synthetic pharmacies, inventory, or fake orders are displayed. Once backend routes (`/api/public/pharmacies`, `/api/patient/pharmacy-orders`) are deployed, verified Peshawar pharmacy listings will populate here automatically.
            </p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm font-semibold text-rose-800">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Medicine Comparison List */}
          <section className="lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-slate-900">
                Medicine Price &amp; Stock Comparison ({medicines.length})
              </h2>
              <button
                type="button"
                onClick={() => void loadMarketplace()}
                className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
              >
                Refresh
              </button>
            </div>

            {loading ? (
              <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center">
                <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
                <p className="text-xs font-semibold text-slate-600">Loading verified pharmacies...</p>
              </div>
            ) : medicines.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
                <p className="text-base font-bold text-slate-800">No medicine listings available</p>
                <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
                  No verified Peshawar pharmacies match your current search or area filters yet. Adjust your filters or check back soon.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {medicines.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3 shadow-2xs flex flex-col justify-between"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                          {item.medicine_name}
                          {item.strength ? ` (${item.strength})` : ""}
                        </h3>
                        <span className="text-sm font-black text-[#0F766E] shrink-0">
                          {formatCurrencyPkr(item.unit_price_pkr)}
                        </span>
                      </div>
                      {item.generic_name && (
                        <p className="text-xs text-slate-500">Generic: {item.generic_name}</p>
                      )}
                      <p className="text-xs font-semibold text-slate-700">
                        {item.pharmacy_name}
                        {item.pharmacy_area ? ` • ${item.pharmacy_area}` : ""}
                      </p>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                            item.in_stock && item.stock_quantity > 0
                              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                              : "bg-rose-50 border-rose-200 text-rose-700"
                          }`}
                        >
                          {item.in_stock && item.stock_quantity > 0
                            ? `In Stock (${item.stock_quantity})`
                            : "Out of Stock"}
                        </span>
                        {item.requires_prescription && (
                          <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            Rx Required
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={!item.in_stock || item.stock_quantity <= 0}
                      onClick={() => handleAddToCart(item)}
                      className="w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 px-3.5 py-2 text-xs font-bold text-white transition cursor-pointer"
                    >
                      Add to Pharmacy Order
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Order Checkout & Home Delivery Panel */}
          <aside className="rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-sm space-y-4">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
              Pharmacy Order &amp; Home Delivery
            </h2>

            {cartItems.length === 0 ? (
              <p className="text-xs text-slate-500">
                Select medicines from an approved pharmacy to calculate totals and choose pickup or Peshawar home delivery.
              </p>
            ) : (
              <div className="space-y-2.5">
                {cartItems.map((entry) => {
                  const liveListing =
                    medicines.find((m) => m.id === entry.listing.id) || entry.listing;
                  const maxQty = getMaxOrderableQuantity(liveListing);
                  const atMax = maxQty <= 0 || entry.quantity >= maxQty;
                  return (
                    <div
                      key={entry.listing.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 truncate">
                          {liveListing.medicine_name}
                        </p>
                        <p className="text-slate-500">
                          {formatCurrencyPkr(liveListing.unit_price_pkr)} each
                          {maxQty > 0 ? ` • Max ${maxQty}` : " • Out of stock"}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          aria-label={`Decrease quantity for ${liveListing.medicine_name}`}
                          onClick={() => handleUpdateQty(entry.listing.id, entry.quantity - 1)}
                          className="h-7 w-7 rounded-lg border border-slate-300 bg-white font-bold cursor-pointer"
                        >
                          -
                        </button>
                        <span className="w-5 text-center font-bold">{entry.quantity}</span>
                        <button
                          type="button"
                          aria-label={`Increase quantity for ${liveListing.medicine_name}`}
                          disabled={atMax}
                          onClick={() => handleUpdateQty(entry.listing.id, entry.quantity + 1)}
                          className="h-7 w-7 rounded-lg border border-slate-300 bg-white font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
                  <div className="flex justify-between">
                    <span>Medicines Subtotal</span>
                    <strong>{formatCurrencyPkr(subtotalPkr)}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Delivery Fee</span>
                    <strong>{formatCurrencyPkr(deliveryFeePkr)}</strong>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-1 text-sm font-black text-[#0F766E]">
                    <span>Estimated Total</span>
                    <span>{formatCurrencyPkr(subtotalPkr + deliveryFeePkr)}</span>
                  </div>
                </div>
              </div>
            )}

            <form onSubmit={handlePlaceOrder} className="space-y-3">
              <div>
                <p className="block text-xs font-bold text-slate-700 mb-1">
                  Fulfillment Option
                </p>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    disabled={!homeDeliverySupported}
                    onClick={() => setFulfillmentMode("home_delivery")}
                    className={`rounded-xl border px-3 py-2 font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      effectiveFulfillmentMode === "home_delivery"
                        ? "border-[#0F766E] bg-teal-50 text-[#0F766E]"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    Home Delivery
                  </button>
                  <button
                    type="button"
                    onClick={() => setFulfillmentMode("pickup")}
                    className={`rounded-xl border px-3 py-2 font-bold cursor-pointer ${
                      effectiveFulfillmentMode === "pickup"
                        ? "border-[#0F766E] bg-teal-50 text-[#0F766E]"
                        : "border-slate-300 bg-white text-slate-700"
                    }`}
                  >
                    Pharmacy Pickup
                  </button>
                </div>
                {!homeDeliverySupported && (
                  <p className="mt-1 text-[11px] font-semibold text-amber-800">
                    Selected pharmacy supports Pharmacy Pickup only.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="pharm-rx-select" className="block text-xs font-bold text-slate-700 mb-1">
                  Doctor Prescription {requiresPrescription ? "* (Required for Rx medicines)" : "(Optional)"}
                </label>
                <select
                  id="pharm-rx-select"
                  name="prescriptionId"
                  value={selectedPrescriptionId}
                  onChange={(e) => setSelectedPrescriptionId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
                >
                  <option value="">
                    {patientPrescriptions.length > 0
                      ? "No prescription attached"
                      : hasPatientSession
                        ? "No active prescriptions found"
                        : "Sign in as a patient to attach a prescription"}
                  </option>
                  {patientPrescriptions.map((rx) => (
                    <option key={rx.id} value={rx.id}>
                      Rx #{rx.id} — {rx.doctor_name_snapshot} (
                      {(rx.items || []).map((i) => i.medicine_name).join(", ") || "No items"})
                    </option>
                  ))}
                  {linkedPrescription &&
                    !patientPrescriptions.some((p) => Number(p.id) === Number(linkedPrescription.id)) && (
                      <option value={linkedPrescription.id}>
                        Rx #{linkedPrescription.id} — {linkedPrescription.doctor_name_snapshot}
                      </option>
                    )}
                </select>
                {requiresPrescription && !attachedPrescriptionId && (
                  <p className="mt-1 text-[11px] font-semibold text-amber-800">
                    Your cart includes Rx-required medicine(s). Attach an active prescription covering those medicines.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="pharm-pay-method" className="block text-xs font-bold text-slate-700 mb-1">
                  Payment Method
                </label>
                <select
                  id="pharm-pay-method"
                  name="paymentMethod"
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(
                      e.target.value as
                        | "cash_on_delivery"
                        | "easypaisa"
                        | "jazzcash"
                        | "bank_transfer"
                    )
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800"
                >
                  <option value="cash_on_delivery">Cash on Delivery</option>
                  <option value="easypaisa">Easypaisa</option>
                  <option value="jazzcash">JazzCash</option>
                  <option value="bank_transfer">Bank Transfer</option>
                </select>
                {paymentMethod !== "cash_on_delivery" && (
                  <p className="mt-1 text-[11px] text-amber-800">
                    Digital payment account details and online receipt verification are not yet enabled in the database schema; order payment remains pending until verified with the pharmacy.
                  </p>
                )}
              </div>

              {effectiveFulfillmentMode === "home_delivery" && (
                <LocationPinMap
                  mode="picker"
                  coordinates={deliveryCoords}
                  locationConsentGranted={locationConsent}
                  address={deliveryAddress}
                  onAddressChange={setDeliveryAddress}
                  onCoordinatesChange={(coords, consent) => {
                    setDeliveryCoords(coords);
                    setLocationConsent(consent);
                  }}
                  onRevokeLocation={() => {
                    setDeliveryCoords(null);
                    setLocationConsent(false);
                  }}
                />
              )}

              {orderNotice && (
                <div
                  role={orderNotice.tone === "error" ? "alert" : "status"}
                  className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                    orderNotice.tone === "error"
                      ? "border-rose-200 bg-rose-50 text-rose-800"
                      : orderNotice.tone === "success"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-amber-200 bg-amber-50 text-amber-900"
                  }`}
                >
                  {orderNotice.text}
                </div>
              )}

              <button
                type="submit"
                disabled={submittingOrder || cartItems.length === 0}
                className="w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 px-4 py-3 text-xs sm:text-sm font-bold text-white cursor-pointer"
              >
                {submittingOrder ? "Submitting Order..." : "Place Pharmacy Order"}
              </button>
            </form>
          </aside>
        </div>
      </div>
    </main>
  );
}

export default function PharmaciesMarketplacePage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#F8FAFC]" />}>
      <PharmacyMarketplaceContent />
    </Suspense>
  );
}
