"use client";

import { FormEvent, Suspense, useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  API_URL,
  formatCurrencyPkr,
  formatDate,
  formatPeshawarLocality,
  formatTime,
  getCurrentPktHHMM,
  getImageUrl,
  getTodayString,
  isValidFutureOrTodayPktDate,
} from "@/lib/api";
import {
  formatRelationshipLabel,
  listPatientFamilyMembers,
  type FamilyMember,
} from "@/lib/clinicalApi";

type LiveQueueSummary = {
  is_clinic_open: boolean;
  accepting_appointments?: boolean;
  avg_consultation_minutes?: number;
  current_serving_token?: string | number | null;
  waiting_count: number;
  estimated_wait_minutes?: number;
};

type Doctor = {
  id: number;
  name: string;
  specialization: string;
  area: string;
  consultation_fee: string;
  is_verified?: boolean;
  verification_status?: string;
  supports_video?: boolean;
  can_book_video?: boolean;
};

type AlternativeDoctor = {
  id: number;
  name: string;
  specialization: string;
  area: string;
  consultation_fee: string | number;
  profile_image: string | null;
  distance_km: number;
  distance_display: string;
  is_same_area: boolean;
  availability: {
    date: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    total_slots: number;
    booked_slots_count: number;
    free_slots_count: number;
    next_available_slot: string;
    available_slots: string[];
  };
};

type Availability = {
  id?: number;
  doctor_id?: number;
  day_of_week: number;
  start_time: string;
  end_time: string;
  is_available: boolean;
};

type PaymentMethod = {
  id: number;
  method: "easypaisa" | "jazzcash" | "bank_transfer" | "cash" | string;
  account_title: string | null;
  account_number: string | null;
  iban: string | null;
  bank_name: string | null;
  instructions: string | null;
};

const days = [
  { value: 1, name: "Monday" },
  { value: 2, name: "Tuesday" },
  { value: 3, name: "Wednesday" },
  { value: 4, name: "Thursday" },
  { value: 5, name: "Friday" },
  { value: 6, name: "Saturday" },
  { value: 0, name: "Sunday" },
];

export default function BookAppointmentPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-slate-50 flex items-center justify-center">
          <p className="text-slate-500">Loading booking page...</p>
        </main>
      }
    >
      <BookAppointmentContent />
    </Suspense>
  );
}

function BookAppointmentContent() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();

  const doctorId = params.id;
  const queryDateParam = searchParams.get("date");
  const queryTimeParam = searchParams.get("time");

  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [availability, setAvailability] = useState<Availability[]>([]);
  const [liveQueue, setLiveQueue] = useState<LiveQueueSummary | null>(null);
  const [loadingLiveQueue, setLoadingLiveQueue] = useState(true);
  const prefillAppliedRef = useRef(false);

  // ✅ All hooks are INSIDE the component — fixed crash
  const [bookedSlots, setBookedSlots] = useState<string[]>([]);
  const [loadingBookedSlots, setLoadingBookedSlots] = useState(false);

  // Payment methods state
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [loadingPaymentMethods, setLoadingPaymentMethods] = useState(true);
  const [paymentError, setPaymentError] = useState("");
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<"cash" | "online">("cash");
  const [paymentGatewayConfig, setPaymentGatewayConfig] = useState<{
    online_payment_enabled: boolean;
    provider: string | null;
    message: string;
  }>({
    online_payment_enabled: false,
    provider: null,
    message: "Online payment gateway is not configured. Please use Cash at Clinic.",
  });

  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [reason, setReason] = useState("");
  const [consultationMode, setConsultationMode] = useState<"in_person" | "online_video">("in_person");
  const [videoConsultationEnabled, setVideoConsultationEnabled] = useState(false);
  const [videoHasTurn, setVideoHasTurn] = useState(false);
  const [videoNotice, setVideoNotice] = useState("");

  const [loadingDoctor, setLoadingDoctor] = useState(true);
  const [loadingAvailability, setLoadingAvailability] = useState(true);

  const [booking, setBooking] = useState(false);
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [loadingFamilyMembers, setLoadingFamilyMembers] = useState(false);
  const [selectedBookingFor, setSelectedBookingFor] = useState<string>("self");
  const [hasPatientSession, setHasPatientSession] = useState(true);
  const lastSlotSyncKeyRef = useRef("");

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  // ==========================================
  // Alternative Doctors State
  // ==========================================
  const [alternatives, setAlternatives] = useState<AlternativeDoctor[]>([]);
  const [loadingAlternatives, setLoadingAlternatives] = useState(false);
  const [alternativesError, setAlternativesError] = useState("");
  const latestAlternativesRequestId = useRef(0);

  // ==========================================
  // Get Doctor
  // ==========================================

  useEffect(() => {
    if (!doctorId) return;

    const fetchDoctor = async () => {
      try {
        const response = await fetch(
          `${API_URL}/api/doctors/${doctorId}`
        );

        const data = await response.json();

        if (!response.ok) {
          setError(data.message || "Doctor not found");
          return;
        }

        setDoctor(data.doctor);
        setVideoConsultationEnabled(Boolean(data.video_consultation_enabled));
        setVideoHasTurn(Boolean(data.video_has_turn));
        setVideoNotice(data.video_notice || "");
        if (!data.doctor?.can_book_video) {
          setConsultationMode("in_person");
        }
      } catch (error) {
        console.error("Doctor fetch error:", error);
        setError("Unable to connect to server");
      } finally {
        setLoadingDoctor(false);
      }
    };

    fetchDoctor();
  }, [doctorId]);

  // ==========================================
  // Get Doctor Availability
  // ==========================================

  useEffect(() => {
    if (!doctorId) return;

    const fetchAvailability = async () => {
      try {
        const response = await fetch(
          `${API_URL}/api/doctors/${doctorId}/availability`
        );

        const data = await response.json();

        if (!response.ok) {
          setError(
            data.message || "Unable to load doctor availability"
          );
          return;
        }

        setAvailability(
          (data.availability || []).filter(
            (item: Availability) => item.is_available
          )
        );
      } catch (error) {
        console.error("Availability fetch error:", error);
        setError("Unable to load doctor availability");
      } finally {
        setLoadingAvailability(false);
      }
    };

    fetchAvailability();
  }, [doctorId]);

  // ==========================================
  // Get Doctor Payment Methods
  // ==========================================

  useEffect(() => {
    if (!doctorId) return;

    const fetchPaymentMethods = async () => {
      try {
        setLoadingPaymentMethods(true);
        setPaymentError("");

        const [methodsRes, configRes] = await Promise.all([
          fetch(`${API_URL}/api/guest/payment-methods/${doctorId}`),
          fetch(`${API_URL}/api/payments/config`).catch(() => null),
        ]);

        const data = await methodsRes.json();

        if (!methodsRes.ok) {
          setPaymentError(
            data.message || "Unable to load payment methods"
          );
          return;
        }

        setPaymentMethods(data.payment_methods || []);

        if (configRes && configRes.ok) {
          const configData = await configRes.json();
          setPaymentGatewayConfig({
            online_payment_enabled: Boolean(configData.online_payment_enabled),
            provider: configData.provider || null,
            message:
              configData.message ||
              "Online payment gateway is not configured. Please use Cash at Clinic.",
          });
          if (!configData.online_payment_enabled) {
            setSelectedPaymentMethod("cash");
          }
        }
      } catch (err) {
        console.error("Payment methods fetch error:", err);
        setPaymentError("Unable to load payment methods");
      } finally {
        setLoadingPaymentMethods(false);
      }
    };

    fetchPaymentMethods();
  }, [doctorId]);

  const fetchLiveQueueStatus = useCallback(async () => {
    if (!doctorId) return;
    try {
      setLoadingLiveQueue(true);
      const response = await fetch(`${API_URL}/api/doctors/${doctorId}/live-queue`);
      if (response.ok) {
        const data = await response.json();
        if (data.success) {
          setLiveQueue(data);
        }
      }
    } catch (err) {
      console.error("Booking live queue fetch error:", err);
    } finally {
      setLoadingLiveQueue(false);
    }
  }, [doctorId]);

  useEffect(() => {
    void Promise.resolve().then(() => {
      void fetchLiveQueueStatus();
    });
  }, [fetchLiveQueueStatus]);

  useEffect(() => {
    const token = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    const rawUser = typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;
    if (!token || !rawUser) {
      void Promise.resolve().then(() => setHasPatientSession(false));
      return;
    }
    try {
      const parsed = JSON.parse(rawUser);
      if (parsed?.role !== "patient") {
        void Promise.resolve().then(() => setHasPatientSession(false));
        return;
      }
    } catch {
      void Promise.resolve().then(() => setHasPatientSession(false));
      return;
    }
    void Promise.resolve().then(() => setHasPatientSession(true));

    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      setLoadingFamilyMembers(true);
      const res = await listPatientFamilyMembers({ includeInactive: false, signal: controller.signal });
      setLoadingFamilyMembers(false);
      if (res.ok) {
        setFamilyMembers(res.data.members || []);
      }
    });
    return () => controller.abort();
  }, []);

  const bookableFamilyMembers = useMemo(
    () => familyMembers.filter((m) => m.is_active && m.can_book_appointments),
    [familyMembers]
  );

  const nonBookableActiveMembers = useMemo(
    () => familyMembers.filter((m) => m.is_active && !m.can_book_appointments),
    [familyMembers]
  );

  // ==========================================
  // Today's Date (Pakistan Standard Time - Asia/Karachi)
  // ==========================================

  const today = useMemo(() => getTodayString(), []);
  const isAcceptingAppointments = liveQueue?.accepting_appointments !== false;

  // ==========================================
  // Selected Day Availability
  // ==========================================

  const selectedDayAvailability = useMemo(() => {
    if (!date) return null;

    const selectedDate = new Date(`${date}T00:00:00Z`);
    const dayOfWeek = selectedDate.getUTCDay();

    return (
      availability.find(
        (item) => item.day_of_week === dayOfWeek && item.is_available
      ) || null
    );
  }, [date, availability]);

  // ==========================================
  // Generate All Time Slots
  // ==========================================

  const timeSlots = useMemo(() => {
    if (!selectedDayAvailability) return [];

    const slots: string[] = [];

    const start = selectedDayAvailability.start_time.slice(0, 5);
    const end = selectedDayAvailability.end_time.slice(0, 5);

    const [startHour, startMinute] = start.split(":").map(Number);
    const [endHour, endMinute] = end.split(":").map(Number);

    let currentMinutes = startHour * 60 + startMinute;
    const endMinutes = endHour * 60 + endMinute;

    while (currentMinutes < endMinutes) {
      const hour = Math.floor(currentMinutes / 60);
      const minute = currentMinutes % 60;

      const formattedTime = `${String(hour).padStart(2, "0")}:${String(
        minute
      ).padStart(2, "0")}`;

      slots.push(formattedTime);
      currentMinutes += 30;
    }

    return slots;
  }, [selectedDayAvailability]);

  // ==========================================
  // Available Slots = Future PKT Slots - Booked Slots
  // ==========================================

  const availableTimeSlots = useMemo(() => {
    const pktNow = getCurrentPktHHMM();
    const pktToday = getTodayString();
    return timeSlots.filter((slot) => {
      if (bookedSlots.includes(slot)) return false;
      if (date && date === pktToday && slot <= pktNow) return false;
      return true;
    });
  }, [timeSlots, bookedSlots, date]);

  // ==========================================
  // Handle Date Change
  // ==========================================

  const handleDateChange = useCallback(
    async (
      selectedDate: string,
      options: { preserveMessages?: boolean; preferredTime?: string | null } = {}
    ) => {
      setDate(selectedDate);
      setTime("");
      if (!options.preserveMessages) {
        setMessage("");
        setError("");
      }
      setBookedSlots([]);

      if (!selectedDate) return;

      if (!isValidFutureOrTodayPktDate(selectedDate)) {
        setError(
          "Please select today or a future date in Pakistan Standard Time."
        );
        return;
      }

      const selected = new Date(`${selectedDate}T00:00:00Z`);
      const dayOfWeek = selected.getUTCDay();

      const matchingDay = availability.find(
        (item) => item.day_of_week === dayOfWeek && item.is_available
      );

      if (!matchingDay) {
        lastSlotSyncKeyRef.current = selectedDate;
        if (!options.preserveMessages) {
          setError(
            "Doctor is not available on this day. Please select another date."
          );
        }
        return;
      }

      lastSlotSyncKeyRef.current = selectedDate;
      setLoadingBookedSlots(true);

      try {
        const response = await fetch(
          `${API_URL}/api/doctors/${doctorId}/booked-slots?date=${selectedDate}`
        );

        const data = await response.json();

        if (!response.ok) {
          if (!options.preserveMessages) {
            setError(data.message || "Unable to load booked slots.");
          }
          return;
        }

        const fetchedBooked: string[] = data.booked_slots || [];
        setBookedSlots(fetchedBooked);

        if (options.preferredTime && /^\d{2}:\d{2}/.test(options.preferredTime)) {
          const cleanPref = options.preferredTime.slice(0, 5);
          const pktToday = getTodayString();
          const pktNow = getCurrentPktHHMM();
          const isSlotInDayWindow =
            cleanPref >= matchingDay.start_time.slice(0, 5) &&
            cleanPref < matchingDay.end_time.slice(0, 5);
          const isPastToday = selectedDate === pktToday && cleanPref <= pktNow;
          if (isSlotInDayWindow && !isPastToday && !fetchedBooked.includes(cleanPref)) {
            setTime(cleanPref);
          }
        }
      } catch (err) {
        console.error("Booked slots fetch error:", err);
        if (!options.preserveMessages) {
          setError("Unable to check booked appointment slots.");
        }
      } finally {
        setLoadingBookedSlots(false);
      }
    },
    [availability, doctorId]
  );

  // Prefill optional ?date= (and ?time=) safely after availability loads
  useEffect(() => {
    if (loadingDoctor || loadingAvailability || prefillAppliedRef.current) return;
    prefillAppliedRef.current = true;

    if (!queryDateParam) return;
    const trimmed = queryDateParam.trim();

    void Promise.resolve().then(() => {
      if (!isValidFutureOrTodayPktDate(trimmed)) {
        setError(
          "The preselected appointment date is invalid or has already passed. Please choose today or a future date."
        );
        return;
      }

      void handleDateChange(trimmed, { preferredTime: queryTimeParam });
    });
  }, [loadingDoctor, loadingAvailability, queryDateParam, queryTimeParam, handleDateChange]);

  useEffect(() => {
    if (loadingAvailability || availability.length === 0 || !date) return;
    if (lastSlotSyncKeyRef.current === date) return;
    void Promise.resolve().then(() => {
      void handleDateChange(date, { preserveMessages: true });
    });
  }, [loadingAvailability, availability.length, date, handleDateChange]);

  // ==========================================
  // Determine if Doctor is Unavailable (Trigger for Alternatives)
  // ==========================================

  const isDoctorUnavailable = useMemo(() => {
    if (loadingDoctor || loadingAvailability) return false;
    if (!isAcceptingAppointments) return true;
    // Condition 1: Doctor has no configured schedule at all
    if (availability.length === 0) return true;
    // Condition 2: Date selected and doctor does not work on that day of week
    if (date && !selectedDayAvailability) return true;
    // Condition 3: Date selected, slots loaded, and all remaining slots are booked or passed
    if (
      date &&
      !loadingBookedSlots &&
      selectedDayAvailability &&
      availableTimeSlots.length === 0
    ) {
      return true;
    }
    return false;
  }, [
    loadingDoctor,
    loadingAvailability,
    isAcceptingAppointments,
    availability.length,
    date,
    selectedDayAvailability,
    loadingBookedSlots,
    availableTimeSlots.length,
  ]);

  const alternativesTargetDate = useMemo(() => {
    return date || today;
  }, [date, today]);

  // ==========================================
  // Fetch Alternative Doctors
  // ==========================================

  const fetchAlternatives = useCallback(
    async (targetDate: string) => {
      if (!doctorId || !targetDate) return;

      const requestId = ++latestAlternativesRequestId.current;
      setLoadingAlternatives(true);
      setAlternativesError("");

      try {
        const response = await fetch(
          `${API_URL}/api/doctors/${doctorId}/alternatives?date=${targetDate}`
        );

        const data = await response.json();

        // Stale response guard (Requirement 9)
        if (requestId !== latestAlternativesRequestId.current) {
          return;
        }

        if (response.ok && data.success) {
          setAlternatives(data.alternatives || []);
          setAlternativesError("");
        } else {
          setAlternatives([]);
          setAlternativesError(
            data.message || "Failed to load alternative doctors."
          );
        }
      } catch (err) {
        if (requestId !== latestAlternativesRequestId.current) return;
        console.error("Alternative doctors fetch error:", err);
        setAlternatives([]);
        setAlternativesError(
          "Unable to connect to server to find alternative doctors."
        );
      } finally {
        if (requestId === latestAlternativesRequestId.current) {
          setLoadingAlternatives(false);
        }
      }
    },
    [doctorId]
  );

  useEffect(() => {
    if (!doctorId || loadingDoctor || loadingAvailability) return;

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      if (isDoctorUnavailable) {
        if (alternativesTargetDate) {
          void fetchAlternatives(alternativesTargetDate);
        }
      } else {
        latestAlternativesRequestId.current++;
        setAlternatives([]);
        setAlternativesError("");
        setLoadingAlternatives(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    doctorId,
    isDoctorUnavailable,
    alternativesTargetDate,
    loadingDoctor,
    loadingAvailability,
    fetchAlternatives,
  ]);

  // ==========================================
  // Book Appointment
  // ==========================================

  const handleBooking = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    setMessage("");
    setError("");

    if (!isAcceptingAppointments) {
      setError(
        "This doctor is currently not accepting new appointments. Please check back later or choose another specialist below."
      );
      return;
    }

    if (!date || !isValidFutureOrTodayPktDate(date)) {
      setError("Please select today or an upcoming appointment date (Pakistan Standard Time).");
      return;
    }

    if (!time) {
      setError("Please select an appointment time.");
      return;
    }

    if (!selectedDayAvailability) {
      setError("Doctor is not available on the selected date.");
      return;
    }

    // ✅ Validate against availableTimeSlots, not timeSlots
    if (!availableTimeSlots.includes(time)) {
      setError("Please select a valid available time slot.");
      return;
    }

    // Get JWT token
    const token = localStorage.getItem("doctorMarkazToken");

    // If user is not logged in
    if (!token) {
      router.push(
        `/login?redirect=${encodeURIComponent(`/doctor/${doctorId}/book`)}`
      );
      return;
    }

    setBooking(true);

    try {
      const response = await fetch(`${API_URL}/api/appointments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          doctor_id: Number(doctorId),
          ...(selectedBookingFor !== "self"
            ? { family_member_id: Number(selectedBookingFor) }
            : {}),
          appointment_date: date,
          appointment_time: time,
          reason: reason,
          consultation_mode: doctor?.can_book_video ? consultationMode : "in_person",
          payment_method: selectedPaymentMethod,
        }),
      });

      const data = await response.json();

      // Token invalid/expired
      if (response.status === 401) {
        localStorage.removeItem("doctorMarkazToken");
        localStorage.removeItem("doctorMarkazUser");

        router.push(
          `/login?redirect=${encodeURIComponent(`/doctor/${doctorId}/book`)}`
        );
        return;
      }

      if (!response.ok) {
        setError(data.message || "Booking failed");
        if (response.status === 409) {
          void fetchLiveQueueStatus();
          if (date) {
            void handleDateChange(date, { preserveMessages: true });
          }
        }
        return;
      }

      // Success — show assigned queue token and fee/payment reference
      const tokenNum = data.appointment?.token_number;
      const bookedMode =
        data.appointment?.consultation_mode === "online_video"
          ? "Online Video Consultation"
          : "In-Person Visit";
      const feeText = formatCurrencyPkr(
        data.appointment?.consultation_fee ?? doctor?.consultation_fee ?? 0
      );
      const refText = data.appointment?.payment_reference
        ? ` Reference: ${data.appointment.payment_reference}.`
        : "";
      const bookedMember =
        data.appointment?.family_member_id
          ? bookableFamilyMembers.find(
              (m) => Number(m.id) === Number(data.appointment.family_member_id)
            )
          : null;
      const recipientText = bookedMember
        ? `For ${bookedMember.full_name} (${formatRelationshipLabel(bookedMember.relationship)}). `
        : "For Myself. ";
      setMessage(
        tokenNum
          ? `${bookedMode} booked successfully! ${recipientText}Your Queue Token is #${tokenNum}. Consultation Fee: ${feeText} (Cash at Clinic — Pending).${refText}`
          : `${bookedMode} booked successfully! ${recipientText}Consultation Fee: ${feeText}.${refText}`
      );

      setDate("");
      setTime("");
      setReason("");
      setBookedSlots([]);
    } catch (error) {
      console.error("Booking error:", error);
      setError("Unable to connect to server");
    } finally {
      setBooking(false);
    }
  };

  // ==========================================
  // Loading Doctor
  // ==========================================

  if (loadingDoctor) {
    return (
      <main className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-slate-500">Loading doctor...</p>
      </main>
    );
  }

  // ==========================================
  // Doctor Not Found
  // ==========================================

  if (error && !doctor) {
    return (
      <main className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
        <div className="text-center">
          <div className="text-5xl mb-4">😔</div>

          <h1 className="text-2xl font-bold text-slate-900">
            Doctor Not Found
          </h1>

          <p className="text-slate-500 mt-2">{error}</p>

          <Link
            href="/"
            className="inline-block mt-6 rounded-xl bg-blue-600 px-6 py-3 font-semibold text-white"
          >
            Back to Doctors
          </Link>
        </div>
      </main>
    );
  }

  // ==========================================
  // Booking Page
  // ==========================================

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      {/* Header */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-40">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 group min-w-0">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-xs shrink-0">
              <svg className="w-4 h-4 sm:w-5 sm:h-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
              </svg>
            </div>
            <span className="text-lg sm:text-xl font-extrabold text-[#1E293B] tracking-tight truncate">
              Doctor <span className="text-[#0F766E]">Markaz</span>
            </span>
          </Link>

          <Link
            href="/dashboard"
            className="text-xs sm:text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition px-2 py-1"
          >
            Dashboard
          </Link>
        </div>
      </header>

      {/* Main */}
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {/* Back */}
        <Link
          href={`/doctor/${doctorId}`}
          className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#0F766E] hover:text-[#115E59] transition"
        >
          <span>← Back to Doctor Profile</span>
        </Link>

        {/* Booking Card */}
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/80 shadow-sm p-4 sm:p-8 mt-4 sm:mt-6">
          {/* Doctor Information */}
          <div className="border-b border-slate-100 pb-5 mb-5 sm:pb-6 sm:mb-6">
            <span className="text-xs font-bold uppercase tracking-wider text-[#0F766E] block">
              Booking Appointment
            </span>

            <div className="flex flex-wrap items-center gap-2 mt-1.5">
              <h1 className="text-2xl sm:text-3xl font-extrabold text-[#1E293B] tracking-tight break-words">
                {doctor?.name}
              </h1>
              {doctor?.is_verified &&
                (!doctor?.verification_status || doctor.verification_status === "approved") && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700">
                    ✓ PMDC Verified
                  </span>
                )}
            </div>

            <p className="text-xs sm:text-sm font-semibold text-teal-700 mt-1">
              {doctor?.specialization}
            </p>

            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              📍 {formatPeshawarLocality(doctor?.area)}
            </p>

            <p className="text-sm sm:text-base text-slate-800 font-bold mt-3">
              Consultation Fee: <span className="text-[#0F766E]">Rs. {parseFloat(doctor?.consultation_fee || "0").toLocaleString()}</span>
            </p>

            {/* Live Booking Acceptance & Queue Summary */}
            {!loadingLiveQueue && liveQueue && (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${
                    liveQueue.accepting_appointments === false
                      ? "bg-rose-50 border-rose-200 text-rose-800"
                      : "bg-emerald-50 border-emerald-200 text-emerald-800"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      liveQueue.accepting_appointments === false ? "bg-rose-500" : "bg-emerald-500"
                    }`}
                  />
                  {liveQueue.accepting_appointments === false
                    ? "Not Accepting New Appointments"
                    : "Accepting New Appointments"}
                </span>

                {liveQueue.accepting_appointments !== false && (
                  <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700">
                    {liveQueue.is_clinic_open
                      ? `Clinic Open · ~${liveQueue.estimated_wait_minutes ?? 0} min est. wait`
                      : `Avg. ${liveQueue.avg_consultation_minutes ?? 15} mins/visit`}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Paused Appointment Notice */}
          {!loadingLiveQueue && !isAcceptingAppointments && (
            <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 sm:p-5 text-xs sm:text-sm text-amber-900 mb-6">
              <strong>New Bookings Paused:</strong> This doctor is currently not accepting new appointments. Existing appointments remain unaffected, or you can pick an available specialist below.
            </div>
          )}

          {/* Availability Loading */}
          {loadingAvailability ? (
            <div className="rounded-xl bg-teal-50/70 border border-teal-200/60 px-4 py-3.5 text-xs sm:text-sm font-semibold text-[#0F766E] mb-6 flex items-center gap-2">
              <div className="h-4 w-4 rounded-full border-2 border-teal-200 border-t-[#0F766E] animate-spin shrink-0" />
              <span>Loading doctor availability...</span>
            </div>
          ) : availability.length === 0 ? (
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3.5 text-xs sm:text-sm text-amber-800 mb-6 font-medium">
              This doctor has not set an active weekly clinic schedule yet.
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-4 sm:p-5 mb-6">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Doctor&apos;s Weekly Practice Days
              </p>

              <div className="flex flex-wrap gap-1.5 sm:gap-2 mt-2.5">
                {days
                  .filter((day) =>
                    availability.some(
                      (item) =>
                        item.day_of_week === day.value && item.is_available
                    )
                  )
                  .map((day) => (
                    <span
                      key={day.value}
                      className="rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-xs font-bold text-emerald-800 shadow-2xs"
                    >
                      {day.name}
                    </span>
                  ))}
              </div>
            </div>
          )}

          {/* Form */}
          {!hasPatientSession && (
            <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs sm:text-sm text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                You can browse available dates and slots below. Patient sign-in is required to confirm your appointment.
              </span>
              <Link
                href={`/login?redirect=${encodeURIComponent(`/doctor/${doctorId}/book`)}`}
                className="shrink-0 font-bold text-[#0F766E] hover:underline"
              >
                Sign in as Patient →
              </Link>
            </div>
          )}

          <form onSubmit={handleBooking} className="space-y-5 sm:space-y-6">
            {/* Family Member Selection */}
            <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-2.5">
              <label
                htmlFor="booking-for-select"
                className="block text-xs font-bold uppercase tracking-wider text-slate-600"
              >
                Who is this appointment for?
              </label>
              <select
                id="booking-for-select"
                value={selectedBookingFor}
                onChange={(e) => setSelectedBookingFor(e.target.value)}
                disabled={loadingFamilyMembers}
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:ring-4 focus:ring-teal-500/10"
              >
                <option value="self">Myself (My Own Patient Profile)</option>
                {bookableFamilyMembers.map((member) => (
                  <option key={member.id} value={String(member.id)}>
                    {member.full_name} ({formatRelationshipLabel(member.relationship)})
                  </option>
                ))}
              </select>
              {nonBookableActiveMembers.length > 0 && (
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Note: {nonBookableActiveMembers.map((m) => m.full_name).join(", ")}{" "}
                  currently have appointment booking permission disabled in Family Members settings.
                </p>
              )}
            </div>

            {/* Consultation Mode */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                Consultation Mode
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setConsultationMode("in_person")}
                  className={`text-left rounded-2xl border p-4 transition cursor-pointer ${
                    consultationMode === "in_person"
                      ? "border-[#0F766E] bg-teal-50/60 ring-2 ring-[#0F766E]/20"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#1E293B]">🏥 In-Person Visit</span>
                    <span className="rounded-full bg-teal-100 text-[#0F766E] px-2 py-0.5 text-[10px] font-bold">
                      Default
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Visit the clinic in person with live queue token tracking.
                  </p>
                </button>

                <button
                  type="button"
                  disabled={!doctor?.can_book_video}
                  onClick={() => doctor?.can_book_video && setConsultationMode("online_video")}
                  className={`text-left rounded-2xl border p-4 transition ${
                    !doctor?.can_book_video
                      ? "border-slate-200 bg-slate-50 opacity-60 cursor-not-allowed"
                      : consultationMode === "online_video"
                      ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-500/20 cursor-pointer"
                      : "border-slate-200 bg-white hover:border-indigo-300 cursor-pointer"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#1E293B]">📹 Online Video</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        doctor?.can_book_video
                          ? "bg-indigo-100 text-indigo-700"
                          : "bg-slate-200 text-slate-600"
                      }`}
                    >
                      {doctor?.can_book_video ? "Available" : "Unavailable"}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    {doctor?.can_book_video
                      ? "Consult with the doctor via embedded video inside Doctor Markaz."
                      : !videoConsultationEnabled
                      ? "Online video consultations are currently disabled on this deployment."
                      : "This doctor is currently accepting In-Person clinic visits only."}
                  </p>
                </button>
              </div>

              {consultationMode === "online_video" && doctor?.can_book_video && (
                <div
                  data-testid="booking-video-notice"
                  className={`mt-2.5 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                    videoHasTurn
                      ? "border-teal-200 bg-teal-50 text-teal-900"
                      : "border-amber-200 bg-amber-50 text-amber-900"
                  }`}
                >
                  {videoNotice ||
                    "Native WebRTC P2P mode (public STUN only): TURN relay credentials are not configured in this environment. Calls on strict symmetric NATs, hospital firewalls, or carrier CGNAT may fail to connect without an external TURN server."}{" "}
                  Your chosen slot is reserved to prevent double-booking.
                </div>
              )}
            </div>

            {/* Date */}
            <div>
              <label htmlFor="booking-date" className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                Appointment Date
              </label>

              <input
                id="booking-date"
                name="appointmentDate"
                type="date"
                value={date}
                onChange={(e) => handleDateChange(e.target.value)}
                onInput={(e) => {
                  const nextVal = e.currentTarget.value;
                  if (nextVal && nextVal !== date) {
                    void handleDateChange(nextVal);
                  }
                }}
                required
                min={today}
                disabled={loadingAvailability || availability.length === 0 || !isAcceptingAppointments}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-3 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:ring-4 focus:ring-teal-500/10 disabled:bg-slate-100 disabled:cursor-not-allowed"
              />

              {date && !isValidFutureOrTodayPktDate(date) && (
                <p className="text-xs sm:text-sm text-rose-600 font-semibold mt-2">
                  Past dates cannot be booked. Please pick today or a future date.
                </p>
              )}

              {date && isValidFutureOrTodayPktDate(date) && !selectedDayAvailability && (
                <p className="text-xs sm:text-sm text-rose-600 font-semibold mt-2">
                  Doctor is not available on this day. Please pick another day.
                </p>
              )}
            </div>

            {/* Time */}
            <div>
              <label htmlFor="booking-time-slot" className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                Appointment Time Slot
              </label>

              {loadingBookedSlots ? (
                <div className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-slate-500 text-xs sm:text-sm flex items-center gap-2">
                  <div className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-teal-600 animate-spin shrink-0" />
                  <span>Checking available slots...</span>
                </div>
              ) : (
                <select
                  id="booking-time-slot"
                  name="appointmentTimeSlot"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  required
                  disabled={
                    !isAcceptingAppointments ||
                    !date ||
                    !isValidFutureOrTodayPktDate(date) ||
                    !selectedDayAvailability ||
                    availableTimeSlots.length === 0
                  }
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-3 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:ring-4 focus:ring-teal-500/10 disabled:bg-slate-100 disabled:cursor-not-allowed"
                >
                  <option value="">
                    {!isAcceptingAppointments
                      ? "Bookings paused by doctor"
                      : !date
                      ? "First select a date above"
                      : !selectedDayAvailability
                      ? "Doctor unavailable on this day"
                      : availableTimeSlots.length === 0
                      ? date === today
                        ? "No remaining slots left today"
                        : "All slots are booked for this day"
                      : "Select available time slot"}
                  </option>

                  {/* Available Slots */}
                  {availableTimeSlots.map((slot) => (
                    <option key={slot} value={slot}>
                      {slot}
                    </option>
                  ))}
                </select>
              )}

              {selectedDayAvailability && !loadingBookedSlots && (
                <p className="text-xs text-slate-500 mt-2">
                  Clinic hours:{" "}
                  {selectedDayAvailability.start_time.slice(0, 5)} to{" "}
                  {selectedDayAvailability.end_time.slice(0, 5)}
                  {bookedSlots.length > 0 && (
                    <span className="ml-2 text-amber-700 font-medium">
                      · {bookedSlots.length} slot
                      {bookedSlots.length !== 1 ? "s" : ""} already taken
                    </span>
                  )}
                </p>
              )}
            </div>

            {/* ==========================================
                Nearby Alternative Doctors (when preferred doctor is unavailable)
            ========================================== */}
            {isDoctorUnavailable && (
              <div className="rounded-2xl border border-teal-200 bg-teal-50/40 p-4 sm:p-6 mt-2">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xl">🩺</span>
                    <h3 className="text-base sm:text-lg font-bold text-[#1E293B]">
                      Nearby Alternative Doctors
                    </h3>
                  </div>
                  {date && (
                    <span className="text-[11px] sm:text-xs font-semibold text-teal-800 bg-white px-3 py-1 rounded-full border border-teal-200 self-start sm:self-auto">
                      For {formatDate(date)}
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-600 mb-4 leading-relaxed">
                  {doctor?.name || "This doctor"} is not available {date ? `on ${formatDate(date)}` : "for appointments"}. We found verified {doctor?.specialization || "matching"} doctors nearby with open slots:
                </p>

                {/* Distance Disclaimer */}
                <div className="flex items-start gap-2 rounded-xl bg-white p-3 text-xs text-slate-600 border border-slate-200 mb-4 shadow-2xs">
                  <span className="text-sm shrink-0">📍</span>
                  <span>
                    <strong>Note on distances:</strong> Distances shown are approximate area-centre centroid estimates between areas.
                  </span>
                </div>

                {/* Loading State */}
                {loadingAlternatives ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
                    <div className="h-6 w-6 mx-auto animate-spin rounded-full border-2 border-teal-200 border-t-[#0F766E] mb-2" />
                    <p className="text-xs font-medium text-slate-600">
                      Searching for nearby alternative doctors with free slots...
                    </p>
                  </div>
                ) : alternativesError ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
                    {alternativesError}
                  </div>
                ) : alternatives.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
                    <div className="text-2xl mb-2">🔍</div>
                    <p className="font-semibold text-slate-800 text-sm">
                      No alternative doctors found
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      No other {doctor?.specialization || "matching"} doctors were found nearby with free slots for {formatDate(alternativesTargetDate)}.
                    </p>
                    <Link
                      href="/"
                      className="inline-block mt-4 rounded-xl bg-[#0F766E] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#115E59] transition"
                    >
                      Browse All Doctors
                    </Link>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {alternatives.map((alt) => {
                      const altImageUrl = getImageUrl(alt.profile_image);
                      return (
                        <div
                          key={alt.id}
                          className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xs hover:border-teal-300 hover:shadow-xs transition"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                            <div className="flex items-start gap-3.5 min-w-0">
                              <div className="h-12 w-12 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center shrink-0 overflow-hidden text-2xl">
                                {altImageUrl ? (
                                  <img
                                    src={altImageUrl}
                                    alt={alt.name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <span>👨‍⚕️</span>
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                  <h4 className="text-sm sm:text-base font-bold text-[#1E293B] break-words">
                                    {alt.name}
                                  </h4>
                                  {alt.is_same_area ? (
                                    <span className="rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 px-2 py-0.5 text-[11px] font-bold">
                                      📍 Same Area ({alt.area})
                                    </span>
                                  ) : (
                                    <span className="rounded-full bg-teal-50 text-teal-800 border border-teal-200 px-2 py-0.5 text-[11px] font-bold">
                                      📍 ~{alt.distance_display} away ({alt.area})
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-[#0F766E] font-semibold mt-0.5">
                                  {alt.specialization}
                                </p>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 mt-2">
                                  <span className="font-bold text-slate-700">
                                    Fee: Rs. {alt.consultation_fee}
                                  </span>
                                  <span>•</span>
                                  <span className="text-emerald-700 font-semibold">
                                    Slot: {formatTime(alt.availability.next_available_slot)}
                                  </span>
                                  <span>•</span>
                                  <span>
                                    {alt.availability.free_slots_count} free slot
                                    {alt.availability.free_slots_count !== 1 ? "s" : ""}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <Link
                              href={`/doctor/${alt.id}/book`}
                              className="w-full sm:w-auto self-start sm:self-center shrink-0 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white font-bold px-4 py-2.5 text-xs transition inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs min-h-[44px]"
                            >
                              <span>Book with this Doctor</span>
                              <span>→</span>
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Reason */}
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-2">
                Reason for Consultation
              </label>

              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Briefly describe your symptoms or visit purpose (e.g., chest pain, routine checkup, fever)..."
                rows={3}
                className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base sm:text-sm text-[#1E293B] outline-none resize-none transition focus:border-[#0F766E] focus:ring-4 focus:ring-teal-500/10 placeholder:text-slate-400"
              />
            </div>

            {/* ==========================================
                Doctor Payment Methods Section
            ========================================== */}
            <div className="rounded-2xl border border-slate-200/80 bg-slate-50 p-4 sm:p-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-xl">💳</span>
                  <h3 className="text-sm sm:text-base font-bold text-[#1E293B]">
                    Payment Methods & Instructions
                  </h3>
                </div>
                <span className="text-xs font-bold text-[#0F766E] bg-white px-3 py-1 rounded-full border border-slate-200 self-start sm:self-auto">
                  Fee: Rs. {parseFloat(doctor?.consultation_fee || "0").toLocaleString()}
                </span>
              </div>

              <p className="text-xs text-slate-500 mb-3 leading-relaxed">
                Select how you will pay the consultation fee ({formatCurrencyPkr(doctor?.consultation_fee)}):
              </p>

              {/* Selectable Payment Option */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                <label
                  className={`flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer transition ${
                    selectedPaymentMethod === "cash"
                      ? "border-[#0F766E] bg-white ring-2 ring-teal-500/20"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment_method"
                    value="cash"
                    checked={selectedPaymentMethod === "cash"}
                    onChange={() => setSelectedPaymentMethod("cash")}
                    className="mt-1 accent-[#0F766E]"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs sm:text-sm font-bold text-slate-900">
                        Cash at Clinic
                      </span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        Available
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                      Pay {formatCurrencyPkr(doctor?.consultation_fee)} in cash at reception. Starts as pending until confirmed.
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 rounded-xl border p-3.5 transition ${
                    paymentGatewayConfig.online_payment_enabled
                      ? selectedPaymentMethod === "online"
                        ? "border-[#0F766E] bg-white ring-2 ring-teal-500/20 cursor-pointer"
                        : "border-slate-200 bg-white hover:border-slate-300 cursor-pointer"
                      : "border-slate-200 bg-slate-100/80 opacity-75 cursor-not-allowed"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment_method"
                    value="online"
                    disabled={!paymentGatewayConfig.online_payment_enabled}
                    checked={selectedPaymentMethod === "online"}
                    onChange={() => {
                      if (paymentGatewayConfig.online_payment_enabled) {
                        setSelectedPaymentMethod("online");
                      }
                    }}
                    className="mt-1 accent-[#0F766E]"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs sm:text-sm font-bold text-slate-900">
                        Online Payment
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          paymentGatewayConfig.online_payment_enabled
                            ? "bg-teal-100 text-[#0F766E]"
                            : "bg-slate-200 text-slate-600"
                        }`}
                      >
                        {paymentGatewayConfig.online_payment_enabled
                          ? paymentGatewayConfig.provider || "Gateway Ready"
                          : "Disabled / Not Configured"}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                      {paymentGatewayConfig.message}
                    </p>
                  </div>
                </label>
              </div>

              {loadingPaymentMethods ? (
                <div className="rounded-xl border border-slate-200 bg-white p-5 text-center">
                  <div className="h-5 w-5 mx-auto animate-spin rounded-full border-2 border-teal-200 border-t-[#0F766E] mb-2" />
                  <p className="text-xs text-slate-500">
                    Loading verified payment methods...
                  </p>
                </div>
              ) : paymentError ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
                  {paymentError}
                </div>
              ) : paymentMethods.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 flex items-start gap-3">
                  <span className="text-2xl shrink-0">💵</span>
                  <div>
                    <p className="font-bold text-slate-800 text-xs sm:text-sm">
                      Cash Payment at Clinic Reception
                    </p>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      Pay consultation fee in cash upon token verification at the clinic.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {paymentMethods.map((pm) => (
                    <PaymentMethodCard key={pm.id} method={pm} />
                  ))}
                </div>
              )}
            </div>

            {/* Success Message */}
            {message && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3.5 text-xs sm:text-sm font-semibold text-emerald-800 break-words">
                {message}
              </div>
            )}

            {/* Error Message */}
            {error && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3.5 text-xs sm:text-sm font-semibold text-rose-700 break-words">
                {error}
              </div>
            )}

            {/* Submit Button */}
            <button
              type="submit"
              disabled={
                booking ||
                loadingLiveQueue ||
                !isAcceptingAppointments ||
                loadingAvailability ||
                loadingBookedSlots ||
                availability.length === 0 ||
                !date ||
                !isValidFutureOrTodayPktDate(date) ||
                !time ||
                !selectedDayAvailability
              }
              className="w-full min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3.5 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer flex items-center justify-center gap-2"
            >
              {!isAcceptingAppointments ? (
                <span>Doctor Not Accepting New Appointments</span>
              ) : booking ? (
                <>
                  <div className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                  <span>Confirming Appointment...</span>
                </>
              ) : (
                <span>Confirm Appointment Booking</span>
              )}
            </button>
          </form>
        </div>
      </section>
    </main>
  );
}

// ==========================================
// Payment Method Card Component
// ==========================================

function PaymentMethodCard({ method }: { method: PaymentMethod }) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = (text: string, key: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const getMethodBadge = (m: string) => {
    switch (m.toLowerCase()) {
      case "easypaisa":
        return {
          label: "Easypaisa",
          icon: "📱",
          badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
        };
      case "jazzcash":
        return {
          label: "JazzCash",
          icon: "📱",
          badgeClass: "bg-red-50 text-red-700 border-red-200",
        };
      case "bank_transfer":
        return {
          label: method.bank_name ? method.bank_name : "Bank Transfer",
          icon: "🏦",
          badgeClass: "bg-blue-50 text-blue-700 border-blue-200",
        };
      case "cash":
        return {
          label: "Cash on Visit",
          icon: "💵",
          badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
        };
      default:
        return {
          label: m,
          icon: "💳",
          badgeClass: "bg-slate-50 text-slate-700 border-slate-200",
        };
    }
  };

  const badge = getMethodBadge(method.method);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      {/* Header */}
      <div className="flex items-center justify-between">
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-bold ${badge.badgeClass}`}
        >
          <span>{badge.icon}</span>
          <span>{badge.label}</span>
        </span>
        {method.bank_name && method.method !== "bank_transfer" && (
          <span className="text-xs text-slate-500 font-medium">
            {method.bank_name}
          </span>
        )}
      </div>

      {/* Details */}
      <div className="mt-3 space-y-2 text-sm">
        {method.account_title && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5 sm:gap-2">
            <span className="text-xs text-slate-500">Account Title:</span>
            <span className="font-semibold text-slate-800">
              {method.account_title}
            </span>
          </div>
        )}

        {method.account_number && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2">
            <span className="text-xs text-slate-500">Account / Mobile No:</span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-bold text-slate-900 tracking-wider">
                {method.account_number}
              </span>
              <button
                type="button"
                onClick={() =>
                  handleCopy(
                    method.account_number || "",
                    `acc-${method.id}`
                  )
                }
                className="inline-flex items-center gap-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-1 text-xs font-medium transition cursor-pointer min-h-[32px]"
                title="Copy account number"
              >
                {copiedKey === `acc-${method.id}` ? (
                  <span className="text-emerald-600 font-semibold">✓ Copied</span>
                ) : (
                  <span>📋 Copy</span>
                )}
              </button>
            </div>
          </div>
        )}

        {method.iban && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2">
            <span className="text-xs text-slate-500">IBAN:</span>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-mono text-xs font-bold text-slate-900 tracking-wider break-all">
                {method.iban}
              </span>
              <button
                type="button"
                onClick={() =>
                  handleCopy(method.iban || "", `iban-${method.id}`)
                }
                className="inline-flex items-center gap-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-1 text-xs font-medium transition cursor-pointer shrink-0 min-h-[32px]"
                title="Copy IBAN"
              >
                {copiedKey === `iban-${method.id}` ? (
                  <span className="text-emerald-600 font-semibold">✓ Copied</span>
                ) : (
                  <span>📋 Copy</span>
                )}
              </button>
            </div>
          </div>
        )}

        {method.instructions && (
          <div className="mt-2 rounded-lg bg-slate-50 border border-slate-100 p-2.5 text-xs text-slate-600">
            <span className="font-semibold text-slate-700">Instructions: </span>
            {method.instructions}
          </div>
        )}
      </div>
    </div>
  );
}
