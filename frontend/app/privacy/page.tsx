import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy — Doctor Markaz",
  description:
    "How Doctor Markaz collects, uses, and protects account, appointment, verification, and consultation data for Peshawar healthcare services.",
};

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0F766E] text-white shadow-sm">
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
              </svg>
            </div>
            <div>
              <span className="text-lg font-bold tracking-tight text-slate-900">
                Doctor <span className="text-[#0F766E]">Markaz</span>
              </span>
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Peshawar Healthcare Portal
              </span>
            </div>
          </Link>

          <nav aria-label="Legal navigation" className="flex items-center gap-2 sm:gap-3">
            <Link
              href="/terms"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition"
            >
              Terms &amp; Conditions
            </Link>
            <Link
              href="/"
              className="rounded-lg bg-[#0F766E] px-3 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-[#115E59] transition"
            >
              Back to Home
            </Link>
          </nav>
        </div>
      </header>

      {/* Content */}
      <div className="mx-auto w-full max-w-4xl px-4 sm:px-6 py-8 sm:py-12 flex-1">
        <article className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-10 shadow-sm space-y-8">
          <div className="border-b border-slate-100 pb-6">
            <span className="inline-flex items-center rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-[#0F766E] border border-teal-200/70">
              Peshawar, Pakistan Only
            </span>
            <h1 className="mt-3 text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              Privacy Policy
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              Last updated: Placeholder — to be confirmed by platform operator prior to public launch.
            </p>
            <p className="mt-4 text-sm sm:text-base text-slate-600 leading-relaxed">
              Doctor Markaz is a Peshawar-focused online healthcare appointment platform connecting patients in Peshawar, Pakistan with doctors practicing in supported Peshawar localities. This Privacy Policy explains what information is collected when you register, book appointments, or apply as a verified practitioner, and how that information is used and protected.
            </p>
          </div>

          <section className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 sm:p-5">
            <h2 className="text-sm font-bold uppercase tracking-wider text-rose-800">
              Important Medical Emergency Notice
            </h2>
            <p className="mt-1.5 text-sm text-rose-900 leading-relaxed">
              Doctor Markaz is intended strictly for scheduled outpatient clinic and video appointments. It must <strong>not</strong> be used in medical emergencies. If you or someone nearby needs urgent or emergency medical attention in Peshawar, contact emergency services (such as Rescue 1122) or visit the nearest hospital emergency department immediately.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              1. Information We Collect
            </h2>
            <ul className="list-disc pl-5 space-y-2 text-sm sm:text-base text-slate-600 leading-relaxed">
              <li>
                <strong>Account and Contact Details:</strong> Full name, Pakistani mobile phone number, optional email address, account role (patient, doctor, or administrator), and password (stored strictly as a cryptographic hash, never in plain text).
              </li>
              <li>
                <strong>Patient Profile Information:</strong> Optional date of birth, gender, and residential address in Peshawar when provided in your patient profile.
              </li>
              <li>
                <strong>Appointment and Queue Data:</strong> Selected doctor, clinic location, scheduled date and time (Pakistan Standard Time), queue token number, check-in timestamps, consultation mode (In-Person or Online Video), optional visit reason, and appointment status history.
              </li>
              <li>
                <strong>Payment Ledger Information:</strong> Consultation fee applicable at booking, chosen payment method (currently Cash at Clinic unless an authorized payment gateway is explicitly active), payment status, and transaction reference records.
              </li>
              <li>
                <strong>Practitioner Credentials and Uploaded Documents:</strong> When doctors register for verification, we collect PMDC registration numbers, issue and expiry dates, medical qualifications, specialization, Peshawar clinic address, and uploaded credential files (such as PMDC certificates, medical degrees, CNIC copies, or clinic documents).
              </li>
              <li>
                <strong>Video Consultation Session Data:</strong> For confirmed Online Video appointments, authenticated session identifiers and WebRTC peer-to-peer connection/ICE relay signaling metadata are processed strictly to connect the assigned doctor and patient. Video and audio streams are not recorded by the platform.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              2. How Your Information Is Used
            </h2>
            <ul className="list-disc pl-5 space-y-2 text-sm sm:text-base text-slate-600 leading-relaxed">
              <li>Creating and authenticating patient, doctor, and administrator accounts.</li>
              <li>Scheduling, confirming, rescheduling, cancelling, and managing clinic queue tokens in Peshawar clinics.</li>
              <li>Sending in-app appointment, queue, verification, and reminder notifications.</li>
              <li>Manually reviewing doctor credentials and uploaded PMDC documents before listing a doctor publicly.</li>
              <li>Maintaining audit trails for credential verification decisions and appointment payment statuses.</li>
              <li>Supporting administrator-assisted account recovery during the pilot phase where automated SMS/OTP recovery is not enabled.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              3. Document Privacy &amp; Access Controls
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Uploaded doctor verification documents are stored privately and are excluded from public doctor profiles and public directory listings. Access to review or download verification files is restricted to authenticated platform administrators and the uploading doctor. Patient profiles and appointment records are scoped to the authenticated account, the assigned doctor (for their scheduled appointments), and authorized platform administrators.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              4. Active Platform Modules &amp; Deferred External Services
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Doctor Markaz supports verified Peshawar doctor appointments, electronic prescriptions, verified pharmacy medicine ordering, diagnostic laboratory test bookings, and consent-based delivery tracking. Patient GPS delivery coordinates are stored only with explicit user consent and are cleared immediately upon revocation or assignment completion. Automated SMS/OTP messaging and live third-party online card/wallet gateways remain inactive unless explicitly enabled in the booking or checkout interface.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              5. Data Security, Retention &amp; Session Protection
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              We use HTTPS in production deployments, hashed passwords, signed authentication tokens bound to account session versions (so password changes invalidate older tokens), role-based access controls, and strict ownership checks on appointments, notifications, and private documents. Data is retained for operational healthcare scheduling, verification audit history, and financial record integrity, or as required by applicable law in Pakistan.
            </p>
          </section>

          <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4 sm:p-5">
            <h2 className="text-base sm:text-lg font-bold text-amber-950">
              6. Operator &amp; Privacy Contact Details (Owner Confirmation Required)
            </h2>
            <p className="text-sm text-amber-900 leading-relaxed">
              Before public commercial launch, the platform owner must replace the placeholders below with verified business and contact details:
            </p>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm text-amber-950 pt-1">
              <div>
                <dt className="font-semibold">Platform Operator / Legal Entity</dt>
                <dd className="text-amber-800">[Legal Entity Name — To Be Confirmed]</dd>
              </div>
              <div>
                <dt className="font-semibold">Operating Location</dt>
                <dd className="text-amber-800">Peshawar, Khyber Pakhtunkhwa, Pakistan</dd>
              </div>
              <div>
                <dt className="font-semibold">Office Address</dt>
                <dd className="text-amber-800">[Registered Peshawar Address — To Be Confirmed]</dd>
              </div>
              <div>
                <dt className="font-semibold">Privacy &amp; Support Contact</dt>
                <dd className="text-amber-800">[Official Support Email &amp; Phone — To Be Confirmed]</dd>
              </div>
            </dl>
          </section>
        </article>
      </div>

      {/* Minimal Legal Footer */}
      <footer className="border-t border-slate-200 bg-white py-6 px-4 sm:px-6 text-xs text-slate-500">
        <div className="mx-auto max-w-4xl flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
          <p>© 2026 Doctor Markaz. Peshawar, Pakistan.</p>
          <div className="flex items-center gap-4">
            <Link href="/privacy" className="font-semibold text-[#0F766E]">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-[#0F766E] transition">
              Terms &amp; Conditions
            </Link>
            <Link href="/" className="hover:text-[#0F766E] transition">
              Home
            </Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
