"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MarketplaceNavbar } from "@/components/MarketplaceNavbar";
import {
  fetchPeshawarAreas,
  registerDeliveryRider,
  type PeshawarAreaOption,
} from "@/lib/marketplaceApi";

export default function RiderRegisterPage() {
  const router = useRouter();
  const [areas, setAreas] = useState<PeshawarAreaOption[]>([]);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [cnicNumber, setCnicNumber] = useState("");
  const [vehicleType, setVehicleType] = useState<"motorcycle" | "car" | "bicycle" | "van">(
    "motorcycle"
  );
  const [vehiclePlate, setVehiclePlate] = useState("");
  const [serviceType, setServiceType] = useState<
    "pharmacy_delivery" | "lab_collection" | "both"
  >("both");
  const [areaId, setAreaId] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "error" | "info" | "success";
    text: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchPeshawarAreas(controller.signal).then((res) => {
      if (res.ok) setAreas(res.data.areas || []);
    });
    return () => controller.abort();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);

    if (fullName.trim().length < 2) {
      setNotice({ tone: "error", text: "Enter your full legal name." });
      return;
    }
    if (!/^(?:0092|\+92|92|0)3\d{9}$/.test(phone.trim().replace(/[\s()-]+/g, ""))) {
      setNotice({ tone: "error", text: "Enter a valid Pakistani mobile number." });
      return;
    }
    if (cnicNumber.replace(/\D/g, "").length !== 13) {
      setNotice({ tone: "error", text: "Enter a valid 13-digit CNIC number." });
      return;
    }
    if (password.length < 6) {
      setNotice({ tone: "error", text: "Password must be at least 6 characters." });
      return;
    }

    setSubmitting(true);
    const res = await registerDeliveryRider({
      full_name: fullName.trim(),
      phone: phone.trim(),
      email: email.trim() || undefined,
      password,
      cnic_number: cnicNumber.trim(),
      vehicle_type: vehicleType,
      vehicle_plate: vehiclePlate.trim() || undefined,
      service_type: serviceType,
      area_id: areaId ? Number(areaId) : null,
    });
    setSubmitting(false);

    if (!res.ok) {
      setNotice({ tone: res.backendPending ? "info" : "error", text: res.message });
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
        "Delivery partner registration submitted for Doctor Markaz Admin verification.",
    });
    if (res.data.token && res.data.user) {
      router.push("/rider-dashboard");
    }
  };

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      <MarketplaceNavbar />

      <div className="max-w-2xl mx-auto px-4 py-8 sm:py-10">
        <div className="mb-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <Link href="/" className="text-xs font-bold text-[#0F766E] hover:underline">
            ← Back to Doctor Markaz
          </Link>
          <Link href="/login" className="text-xs font-semibold text-slate-600 hover:text-[#0F766E]">
            Already registered? Sign In
          </Link>
        </div>

        <section className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-6">
          <div>
            <span className="inline-flex rounded-full bg-teal-50 border border-teal-200 px-3 py-1 text-[11px] font-bold text-[#0F766E]">
              Peshawar Medical Logistics &amp; Sample Collection
            </span>
            <h1 className="text-2xl font-black text-slate-900 mt-2">
              Register as Delivery &amp; Collection Partner
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Riders and laboratory sample collectors must be verified by Doctor Markaz Admin before receiving delivery or home-collection assignments.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rd-name" className="block text-xs font-bold text-slate-700 mb-1">
                  Full Name *
                </label>
                <input
                  id="rd-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="rd-phone" className="block text-xs font-bold text-slate-700 mb-1">
                  Mobile Number *
                </label>
                <input
                  id="rd-phone"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="03001234567"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="rd-cnic" className="block text-xs font-bold text-slate-700 mb-1">
                  CNIC Number (13 digits) *
                </label>
                <input
                  id="rd-cnic"
                  type="text"
                  required
                  value={cnicNumber}
                  onChange={(e) => setCnicNumber(e.target.value)}
                  placeholder="17301-1234567-1"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="rd-area" className="block text-xs font-bold text-slate-700 mb-1">
                  Primary Peshawar Zone
                </label>
                <select
                  id="rd-area"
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
                <label htmlFor="rd-veh" className="block text-xs font-bold text-slate-700 mb-1">
                  Vehicle Type
                </label>
                <select
                  id="rd-veh"
                  value={vehicleType}
                  onChange={(e) =>
                    setVehicleType(
                      e.target.value as "motorcycle" | "car" | "bicycle" | "van"
                    )
                  }
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm"
                >
                  <option value="motorcycle">Motorcycle</option>
                  <option value="car">Car</option>
                  <option value="van">Medical Van</option>
                  <option value="bicycle">Bicycle</option>
                </select>
              </div>

              <div>
                <label htmlFor="rd-plate" className="block text-xs font-bold text-slate-700 mb-1">
                  Vehicle Plate (Optional)
                </label>
                <input
                  id="rd-plate"
                  type="text"
                  value={vehiclePlate}
                  onChange={(e) => setVehiclePlate(e.target.value)}
                  placeholder="e.g., PES-4821"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="rd-scope" className="block text-xs font-bold text-slate-700 mb-1">
                Assignment Scope
              </label>
              <select
                id="rd-scope"
                value={serviceType}
                onChange={(e) =>
                  setServiceType(
                    e.target.value as "pharmacy_delivery" | "lab_collection" | "both"
                  )
                }
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm"
              >
                <option value="both">Both Pharmacy Delivery &amp; Lab Sample Collection</option>
                <option value="pharmacy_delivery">Pharmacy Medicine Delivery Only</option>
                <option value="lab_collection">Laboratory Sample Collection Only</option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rd-email" className="block text-xs font-bold text-slate-700 mb-1">
                  Email (Optional)
                </label>
                <input
                  id="rd-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label htmlFor="rd-pass" className="block text-xs font-bold text-slate-700 mb-1">
                  Account Password *
                </label>
                <input
                  id="rd-pass"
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
              {submitting ? "Submitting Registration..." : "Submit Partner Registration"}
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
