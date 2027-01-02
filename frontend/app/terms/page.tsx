import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Terms & Conditions — Doctor Markaz",
  description:
    "Terms of use, appointment rules, practitioner verification scope, and limitations for Doctor Markaz in Peshawar, Pakistan.",
};

export default function TermsAndConditionsPage() {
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
              href="/privacy"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition"
            >
              Privacy Policy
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
              Terms &amp; Conditions
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              Last updated: Placeholder — to be confirmed by platform operator prior to public launch.
            </p>
            <p className="mt-4 text-sm sm:text-base text-slate-600 leading-relaxed">
              These Terms &amp; Conditions govern your use of Doctor Markaz, an online doctor discovery, clinic queue management, and scheduled appointment platform operating exclusively for Peshawar, Pakistan. By creating an account or using the platform, you agree to these terms.
            </p>
          </div>

          <section className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 sm:p-5">
            <h2 className="text-sm font-bold uppercase tracking-wider text-rose-800">
              No Emergency Medical Services or Medical Advice
            </h2>
            <p className="mt-1.5 text-sm text-rose-900 leading-relaxed">
              Doctor Markaz is a scheduling and practice coordination platform only. It does not practice medicine, provide clinical diagnoses, prescribe treatment, or handle medical emergencies. For any emergency medical condition in Peshawar, immediately dial Rescue 1122 or go to the nearest hospital emergency unit.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              1. Peshawar Service Scope
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Doctor Markaz serves outpatient healthcare clinics and patients in Peshawar, Pakistan. Public doctor listings, area filters, and clinic schedules are scoped to supported Peshawar localities. Any historical records from earlier prototypes outside Peshawar are excluded from public discovery.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              2. Account Registration &amp; User Responsibilities
            </h2>
            <ul className="list-disc pl-5 space-y-2 text-sm sm:text-base text-slate-600 leading-relaxed">
              <li>You must provide accurate identification and a valid Pakistani mobile phone number when registering.</li>
              <li>You are responsible for safeguarding your login credentials and notifying support if unauthorized access is suspected.</li>
              <li>You agree not to book duplicate or bad-faith appointments, upload forged documents, bypass security controls, or misuse clinic queues.</li>
              <li>During the current pilot phase, forgotten passwords are reset through administrator-assisted verification rather than automated SMS codes.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              3. Doctor Verification &amp; Scope of Listings
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Practitioners applying to join Doctor Markaz must submit their PMDC registration details, clinic location in Peshawar, and supporting credentials for manual review by platform administrators. Unverified, rejected, or suspended doctors are blocked from appearing in public search and accepting appointments. While Doctor Markaz checks submitted credentials prior to listing, each practitioner remains independently responsible for maintaining valid licensure and for all clinical care they provide.
            </p>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Verified Peshawar pharmacies, diagnostic laboratories, and delivery partners undergo independent administrator verification prior to publishing listings or fulfilling orders. Each partner remains responsible for maintaining valid Drug Sale Licenses or KP Healthcare Commission / regulatory registrations and complying with prescription-medicine requirements.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              4. Appointments, Queue Tokens &amp; Cancellations
            </h2>
            <ul className="list-disc pl-5 space-y-2 text-sm sm:text-base text-slate-600 leading-relaxed">
              <li>All appointment slots and booking windows operate on Pakistan Standard Time (PKT).</li>
              <li>Estimated queue wait times shown on doctor profiles and dashboards are estimates derived from clinic queue counts and configured average consultation durations, not guaranteed wait times.</li>
              <li>Doctors may pause new bookings, confirm or cancel appointments, or reschedule slots according to clinic capacity. Patients may cancel or reschedule eligible appointments through their dashboard before consultation completion.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              5. Consultation Fees &amp; Payments
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Consultation fees are determined by each doctor and recorded as a fee snapshot at the time you book. Currently, <strong>Cash at Clinic</strong> is the supported active payment method unless an authorized online payment gateway is explicitly configured and displayed at checkout. Doctor Markaz is not responsible for disputes over clinical services delivered at third-party clinics.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              6. Online Video Consultations
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Online Video Consultations are available only for confirmed video appointments with PMDC-approved doctors who have enabled video consultations, within the active PKT consultation window. Connectivity depends on participant internet bandwidth, device camera/microphone permissions, and network/firewall conditions.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              7. Limitation of Liability &amp; Governing Law
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              To the extent permitted by applicable law in Pakistan, Doctor Markaz provides the scheduling platform on an &ldquo;as available&rdquo; basis and is not liable for medical outcomes, practitioner clinical decisions, clinic delays, or temporary connectivity interruptions. These terms are governed by the laws of Pakistan.
            </p>
          </section>

          <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4 sm:p-5">
            <h2 className="text-base sm:text-lg font-bold text-amber-950">
              8. Business &amp; Legal Placeholders (Owner Confirmation Required)
            </h2>
            <p className="text-sm text-amber-900 leading-relaxed">
              The following operator details must be filled in and verified by the business owner before commercial release:
            </p>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm text-amber-950 pt-1">
              <div>
                <dt className="font-semibold">Registered Legal Entity</dt>
                <dd className="text-amber-800">[Entity / Business Name — To Be Confirmed]</dd>
              </div>
              <div>
                <dt className="font-semibold">Registered Office Address</dt>
                <dd className="text-amber-800">[Peshawar Office Address — To Be Confirmed]</dd>
              </div>
              <div>
                <dt className="font-semibold">Support &amp; Legal Notices</dt>
                <dd className="text-amber-800">[Official Support Email &amp; Phone — To Be Confirmed]</dd>
              </div>
              <div>
                <dt className="font-semibold">Cancellation / Refund Window</dt>
                <dd className="text-amber-800">[Clinic Refund Policy Window — To Be Confirmed]</dd>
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
            <Link href="/privacy" className="hover:text-[#0F766E] transition">
              Privacy Policy
            </Link>
            <Link href="/terms" className="font-semibold text-[#0F766E]">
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
