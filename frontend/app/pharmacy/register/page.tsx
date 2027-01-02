"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";
import {
  fetchPeshawarAreas,
  registerPharmacyPartner,
  type PeshawarAreaOption,
} from "@/lib/marketplaceApi";

export default function PharmacyRegisterPage() {
  const router = useRouter();
  const [areas, setAreas] = useState<PeshawarAreaOption[]>([]);
  const [pharmacyName, setPharmacyName] = useState("");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [areaId, setAreaId] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [deliveryAvailable, setDeliveryAvailable] = useState(true);
  const [deliveryFeePkr, setDeliveryFeePkr] = useState("150");

  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "error" | "info" | "success";
    text: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPeshawarAreas(controller.signal).then((res) => {
      if (res.ok) {
        setAreas(res.data.areas || []);
      }
    });
    return () => controller.abort();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);

    if (pharmacyName.trim().length < 2 || licenseNumber.trim().length < 3) {
      setNotice({
        tone: "error",
        text: "Pharmacy name and Drug Sale License number are required.",
      });
      return;
    }
    if (address.trim().length < 5) {
      setNotice({
        tone: "error",
        text: "Please enter the complete Peshawar pharmacy address.",
      });
      return;
    }
    if (!/^(?:0092|\+92|92|0)3\d{9}$/.test(phone.trim().replace(/[\s()-]+/g, ""))) {
      setNotice({
        tone: "error",
        text: "Enter a valid Pakistani mobile number (e.g. 03001234567).",
      });
      return;
    }
    if (password.length < 6) {
      setNotice({ tone: "error", text: "Password must be at least 6 characters." });
      return;
    }

    setSubmitting(true);
    const res = await registerPharmacyPartner({
      pharmacy_name: pharmacyName.trim(),
      license_number: licenseNumber.trim(),
      area_id: areaId ? Number(areaId) : null,
      address: address.trim(),
      phone: phone.trim(),
      email: email.trim() || undefined,
      password,
      delivery_available: deliveryAvailable,
      delivery_fee_pkr: Math.max(0, Number(deliveryFeePkr) || 0),
    });
    setSubmitting(false);

    if (!res.ok) {
      setNotice({
        tone: res.backendPending ? "info" : "error",
        text: res.message,
      });
      return;
    }

    if (res.data.token && res.data.user) {
      localStorage.setItem("doctorMarkazToken", res.data.token);
      localStorage.setItem("doctorMarkazUser", JSON.stringify(res.data.user));
    }

    setNotice({
      tone: "success",
      text:
        res.data.message ||
        "Pharmacy registration submitted for Doctor Markaz Admin verification.",
    });
    if (res.data.token && res.data.user) {
      router.push("/pharmacy-dashboard");
    }
  };

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      <MarketplaceNavbar />

      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-10">
        <div className="mb-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <Link href="/pharmacies" className="text-xs font-bold text-[#0F766E] hover:underline">
            ← Back to Pharmacy Marketplace
          </Link>
          <Link href="/login" className="text-xs font-semibold text-slate-600 hover:text-[#0F766E]">
            Already registered? Sign In
          </Link>
        </div>

        <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-6">
          <div>
            <span className="inline-flex rounded-full bg-teal-50 border border-teal-200 px-3 py-1 text-[11px] font-bold text-[#0F766E]">
              Peshawar Pharmacy Partner Onboarding
            </span>
            <h1 className="text-2xl font-black text-slate-900 mt-2">
              Register Pharmacy Partner
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              All Peshawar pharmacies must pass Doctor Markaz Admin license verification before publishing medicines or receiving patient orders.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ph-name" className="block text-xs font-bold text-slate-700 mb-1">
                  Pharmacy Name *
                </label>
                <input
                  id="ph-name"
                  type="text"
                  required
                  value={pharmacyName}
                  onChange={(e) => setPharmacyName(e.target.value)}
                  placeholder="e.g., Khyber Care Pharmacy"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ph-lic" className="block text-xs font-bold text-slate-700 mb-1">
                  Drug Sale License No. *
                </label>
                <input
                  id="ph-lic"
                  type="text"
                  required
                  value={licenseNumber}
                  onChange={(e) => setLicenseNumber(e.target.value)}
                  placeholder="e.g., KP-DSL-45821"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ph-area" className="block text-xs font-bold text-slate-700 mb-1">
                  Peshawar Locality
                </label>
                <select
                  id="ph-area"
                  value={areaId}
                  onChange={(e) => setAreaId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm"
                >
                  <option value="">Select locality</option>
                  {areas.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="ph-phone" className="block text-xs font-bold text-slate-700 mb-1">
                  Mobile Number *
                </label>
                <input
                  id="ph-phone"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="03001234567"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="ph-address" className="block text-xs font-bold text-slate-700 mb-1">
                Complete Peshawar Address *
              </label>
              <input
                id="ph-address"
                type="text"
                required
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Shop 4, Medical Arcade, University Road, Peshawar"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ph-email" className="block text-xs font-bold text-slate-700 mb-1">
                  Email (Optional)
                </label>
                <input
                  id="ph-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="pharmacy@example.pk"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="ph-pass" className="block text-xs font-bold text-slate-700 mb-1">
                  Account Password *
                </label>
                <input
                  id="ph-pass"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-800">
                <input
                  type="checkbox"
                  checked={deliveryAvailable}
                  onChange={(e) => setDeliveryAvailable(e.target.checked)}
                />
                <span>Provide Peshawar Home Delivery</span>
              </label>

              {deliveryAvailable && (
                <div className="flex items-center gap-2">
                  <label htmlFor="ph-fee" className="text-xs font-semibold text-slate-600">
                    Delivery Fee (PKR):
                  </label>
                  <input
                    id="ph-fee"
                    type="number"
                    min={0}
                    max={50000}
                    value={deliveryFeePkr}
                    onChange={(e) => setDeliveryFeePkr(e.target.value)}
                    className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                  />
                </div>
              )}
            </div>

            {notice && (
              <div
                role={notice.tone === "error" ? "alert" : "status"}
                className={`rounded-xl border px-4 py-3 text-xs sm:text-sm font-semibold ${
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
              className="w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 px-5 py-3 text-sm font-bold text-white cursor-pointer"
            >
              {submitting ? "Submitting Registration..." : "Submit Pharmacy Registration"}
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
