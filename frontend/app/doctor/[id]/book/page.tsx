"use client";

import { FormEvent, useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { formatDate, formatTime, getImageUrl } from "@/lib/api";

const API_URL = process.env.NEXT_PUBLIC_API_URL;

type Doctor = {
  id: number;
  name: string;
  specialization: string;
  area: string;
  consultation_fee: string;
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
  const params = useParams();
  const router = useRouter();

  const doctorId = params.id;

  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [availability, setAvailability] = useState<Availability[]>([]);

  // ✅ All hooks are INSIDE the component — fixed crash
  const [bookedSlots, setBookedSlots] = useState<string[]>([]);
  const [loadingBookedSlots, setLoadingBookedSlots] = useState(false);

  // Payment methods state
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [loadingPaymentMethods, setLoadingPaymentMethods] = useState(true);
  const [paymentError, setPaymentError] = useState("");

  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [reason, setReason] = useState("");

  const [loadingDoctor, setLoadingDoctor] = useState(true);
  const [loadingAvailability, setLoadingAvailability] = useState(true);

  const [booking, setBooking] = useState(false);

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

        const response = await fetch(
          `${API_URL}/api/guest/payment-methods/${doctorId}`
        );

        const data = await response.json();

        if (!response.ok) {
          setPaymentError(
            data.message || "Unable to load payment methods"
          );
          return;
        }

        setPaymentMethods(data.payment_methods || []);
      } catch (err) {
        console.error("Payment methods fetch error:", err);
        setPaymentError("Unable to load payment methods");
      } finally {
        setLoadingPaymentMethods(false);
      }
    };

    fetchPaymentMethods();
  }, [doctorId]);

  // ==========================================
  // Today's Date
  // ==========================================

  const today = useMemo(() => {
    const currentDate = new Date();

    const year = currentDate.getFullYear();
    const month = String(currentDate.getMonth() + 1).padStart(2, "0");
    const day = String(currentDate.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }, []);

  // ==========================================
  // Selected Day Availability
  // ==========================================

  const selectedDayAvailability = useMemo(() => {
    if (!date) return null;

    const selectedDate = new Date(`${date}T00:00:00`);
    const dayOfWeek = selectedDate.getDay();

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
  // ✅ Available Slots = All Slots - Booked Slots (actually used in the select)
  // ==========================================

  const availableTimeSlots = useMemo(() => {
    return timeSlots.filter((slot) => !bookedSlots.includes(slot));
  }, [timeSlots, bookedSlots]);

  // ==========================================
  // Handle Date Change
  // ==========================================

  const handleDateChange = async (selectedDate: string) => {
    setDate(selectedDate);
    setTime("");
    setMessage("");
    setError("");
    setBookedSlots([]);

    if (!selectedDate) return;

    const selected = new Date(`${selectedDate}T00:00:00`);
    const dayOfWeek = selected.getDay();

    const available = availability.some(
      (item) => item.day_of_week === dayOfWeek && item.is_available
    );

    if (!available) {
      setError(
        "Doctor is not available on this day. Please select another date."
      );
      return;
    }

    // Get already booked slots
    setLoadingBookedSlots(true);

    try {
      const response = await fetch(
        `${API_URL}/api/doctors/${doctorId}/booked-slots?date=${selectedDate}`
      );

      const data = await response.json();

      if (!response.ok) {
        setError(data.message || "Unable to load booked slots.");
        return;
      }

      setBookedSlots(data.booked_slots || []);
    } catch (error) {
      console.error("Booked slots fetch error:", error);
      setError("Unable to check booked appointment slots.");
    } finally {
      setLoadingBookedSlots(false);
    }
  };

  // ==========================================
  // Determine if Doctor is Unavailable (Trigger for Alternatives)
  // ==========================================

  const isDoctorUnavailable = useMemo(() => {
    if (loadingDoctor || loadingAvailability) return false;
    // Condition 1: Doctor has no configured schedule at all
    if (availability.length === 0) return true;
    // Condition 2: Date selected and doctor does not work on that day of week
    if (date && !selectedDayAvailability) return true;
    // Condition 3: Date selected, slots loaded, and all are booked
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

    if (isDoctorUnavailable) {
      if (alternativesTargetDate) {
        fetchAlternatives(alternativesTargetDate);
      }
    } else {
      latestAlternativesRequestId.current++;
      setAlternatives([]);
      setAlternativesError("");
      setLoadingAlternatives(false);
    }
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

    if (!date) {
      setError("Please select an appointment date.");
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
          appointment_date: date,
          appointment_time: time,
          reason: reason,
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
        if (response.status === 409 && date) {
          handleDateChange(date);
        }
        return;
      }

      // Success — show assigned queue token and link
      const tokenNum = data.appointment?.token_number;
      setMessage(
        tokenNum
          ? `Appointment booked successfully! Your Queue Token is #${tokenNum}. You can track your live queue position on your dashboard.`
          : "Appointment booked successfully! Your appointment is pending confirmation."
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
    <main className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="bg-white border-b">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between">
          <Link href="/" className="text-2xl font-bold text-blue-700">
            Doctor Markaz
          </Link>

          <Link
            href="/dashboard"
            className="text-sm font-medium text-slate-600 hover:text-blue-600"
          >
            Dashboard
          </Link>
        </div>
      </header>

      {/* Main */}
      <section className="max-w-3xl mx-auto px-4 py-8">
        {/* Back */}
        <Link
          href={`/doctor/${doctorId}`}
          className="text-sm font-medium text-blue-600 hover:text-blue-700"
        >
          ← Back to Doctor
        </Link>

        {/* Booking Card */}
        <div className="bg-white rounded-3xl shadow-sm p-6 sm:p-8 mt-6">
          {/* Doctor Information */}
          <div className="border-b pb-6 mb-6">
            <p className="text-sm text-blue-600 font-medium">
              Booking Appointment
            </p>

            <h1 className="text-3xl font-bold text-slate-900 mt-2">
              {doctor?.name}
            </h1>

            <p className="text-slate-500 mt-2">{doctor?.specialization}</p>

            <p className="text-slate-500 mt-1">📍 {doctor?.area}</p>

            <p className="text-slate-700 font-semibold mt-3">
              Consultation Fee: Rs. {doctor?.consultation_fee}
            </p>
          </div>

          {/* Availability Loading */}
          {loadingAvailability ? (
            <div className="rounded-xl bg-blue-50 px-4 py-4 text-blue-700 mb-6">
              Loading doctor availability...
            </div>
          ) : availability.length === 0 ? (
            <div className="rounded-xl bg-yellow-50 px-4 py-4 text-yellow-700 mb-6">
              This doctor has not set any available appointment time yet.
            </div>
          ) : (
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-4 mb-6">
              <p className="text-sm font-semibold text-slate-800">
                Doctor&apos;s Available Days
              </p>

              <div className="flex flex-wrap gap-2 mt-3">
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
                      className="rounded-full bg-green-100 px-3 py-1 text-sm font-medium text-green-700"
                    >
                      {day.name}
                    </span>
                  ))}
              </div>
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleBooking} className="space-y-6">
            {/* Date */}
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">
                Appointment Date
              </label>

              <input
                type="date"
                value={date}
                onChange={(e) => handleDateChange(e.target.value)}
                required
                min={today}
                disabled={loadingAvailability || availability.length === 0}
                className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:cursor-not-allowed"
              />

              {date && !selectedDayAvailability && (
                <p className="text-sm text-red-600 mt-2">
                  Doctor is not available on this day.
                </p>
              )}
            </div>

            {/* Time */}
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-2">
                Appointment Time
              </label>

              {loadingBookedSlots ? (
                <div className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-slate-500 text-sm">
                  Checking available slots...
                </div>
              ) : (
                <select
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  required
                  disabled={
                    !date ||
                    !selectedDayAvailability ||
                    availableTimeSlots.length === 0
                  }
                  className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:cursor-not-allowed"
                >
                  <option value="">
                    {!date
                      ? "First select a date"
                      : !selectedDayAvailability
                      ? "Doctor unavailable on this day"
                      : availableTimeSlots.length === 0
                      ? "All slots are booked for this day"
                      : "Select available time"}
                  </option>

                  {/* ✅ Using availableTimeSlots — booked slots are excluded */}
                  {availableTimeSlots.map((slot) => (
                    <option key={slot} value={slot}>
                      {slot}
                    </option>
                  ))}
                </select>
              )}

              {selectedDayAvailability && !loadingBookedSlots && (
                <p className="text-xs text-slate-500 mt-2">
                  Available from{" "}
                  {selectedDayAvailability.start_time.slice(0, 5)} to{" "}
                  {selectedDayAvailability.end_time.slice(0, 5)}
                  {bookedSlots.length > 0 && (
                    <span className="ml-2 text-amber-600">
                      · {bookedSlots.length} slot
                      {bookedSlots.length !== 1 ? "s" : ""} already booked
                    </span>
                  )}
                </p>
              )}
            </div>

            {/* ==========================================
                Nearby Alternative Doctors (when preferred doctor is unavailable)
            ========================================== */}
            {isDoctorUnavailable && (
              <div className="rounded-2xl border border-blue-100 bg-blue-50/40 p-5 sm:p-6 mt-2">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-2xl">🩺</span>
                    <h3 className="text-lg font-bold text-slate-900">
                      Nearby Alternative Doctors
                    </h3>
                  </div>
                  {date && (
                    <span className="text-xs font-semibold text-blue-700 bg-white px-3 py-1 rounded-full border border-blue-200 self-start sm:self-auto">
                      For {formatDate(date)}
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-600 mb-4 leading-relaxed">
                  {doctor?.name || "This doctor"} is not available {date ? `on ${formatDate(date)}` : "for appointments"}. We found the following verified {doctor?.specialization || "matching"} doctors nearby with open slots:
                </p>

                {/* Distance Disclaimer (Requirement 6) */}
                <div className="flex items-start gap-2 rounded-xl bg-white p-3 text-xs text-slate-600 border border-slate-200 mb-4 shadow-2xs">
                  <span className="text-sm shrink-0">📍</span>
                  <span>
                    <strong>Note on distances:</strong> Distances shown are approximate area-centre (centroid) distances between areas, not exact clinic door-to-door distances.
                  </span>
                </div>

                {/* Loading State (Requirement 10) */}
                {loadingAlternatives ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
                    <div className="h-6 w-6 mx-auto animate-spin rounded-full border-2 border-blue-200 border-t-blue-600 mb-2" />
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
                    <div className="text-3xl mb-2">🔍</div>
                    <p className="font-semibold text-slate-800 text-sm">
                      No alternative doctors found
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      No other {doctor?.specialization || "matching"} doctors were found nearby with genuinely free slots for {formatDate(alternativesTargetDate)}.
                    </p>
                    <Link
                      href="/"
                      className="inline-block mt-4 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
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
                          className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xs hover:border-blue-300 hover:shadow-xs transition"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                            <div className="flex items-start gap-3.5">
                              <div className="h-12 w-12 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center shrink-0 overflow-hidden text-2xl">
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
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <h4 className="text-base font-bold text-slate-900">
                                    {alt.name}
                                  </h4>
                                  {alt.is_same_area ? (
                                    <span className="rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 px-2.5 py-0.5 text-xs font-bold">
                                      📍 Same Area ({alt.area})
                                    </span>
                                  ) : (
                                    <span className="rounded-full bg-blue-100 text-blue-800 border border-blue-200 px-2.5 py-0.5 text-xs font-bold">
                                      📍 ~{alt.distance_display} away ({alt.area})
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-blue-600 font-medium mt-0.5">
                                  {alt.specialization}
                                </p>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 mt-2">
                                  <span className="font-semibold text-slate-700">
                                    💰 Fee: Rs. {alt.consultation_fee}
                                  </span>
                                  <span>•</span>
                                  <span className="text-emerald-700 font-semibold">
                                    🕒 Next Slot: {formatTime(alt.availability.next_available_slot)}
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
                              className="self-start sm:self-center shrink-0 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold px-4 py-2.5 text-xs transition inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                            >
                              <span>📅 Book with this Doctor</span>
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
              <label className="block text-sm font-medium text-slate-700 mb-2">
                Reason for Visit
              </label>

              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Example: Fever, checkup, headache..."
                rows={4}
                className="w-full rounded-xl border border-slate-300 px-4 py-3 outline-none resize-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>

            {/* ==========================================
                Doctor Payment Methods Section
            ========================================== */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 sm:p-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-xl">💳</span>
                  <h3 className="text-base font-bold text-slate-900">
                    Payment Information
                  </h3>
                </div>
                <span className="text-xs font-semibold text-slate-600 bg-white px-3 py-1 rounded-full border border-slate-200 self-start sm:self-auto">
                  Consultation Fee: Rs. {doctor?.consultation_fee}
                </span>
              </div>

              <p className="text-xs text-slate-500 mb-4 leading-relaxed">
                Pay the fee directly to the doctor using any of the available payment methods below:
              </p>

              {loadingPaymentMethods ? (
                <div className="rounded-xl border border-slate-200 bg-white p-5 text-center">
                  <div className="h-5 w-5 mx-auto animate-spin rounded-full border-2 border-blue-200 border-t-blue-600 mb-2" />
                  <p className="text-xs text-slate-500">
                    Loading payment methods...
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
                    <p className="font-semibold text-slate-800">
                      Cash Payment at Clinic
                    </p>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      This doctor accepts payment in cash at the clinic upon arrival. Online payment accounts have not been listed.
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
              <div className="rounded-xl bg-green-50 border border-green-200 px-4 py-3 text-green-700">
                {message}
              </div>
            )}

            {/* Error Message */}
            {error && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-red-600">
                {error}
              </div>
            )}

            {/* Button */}
            <button
              type="submit"
              disabled={
                booking ||
                loadingAvailability ||
                loadingBookedSlots ||
                availability.length === 0 ||
                !date ||
                !time ||
                !selectedDayAvailability
              }
              className="w-full rounded-xl bg-blue-600 px-4 py-3 font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {booking ? "Booking Appointment..." : "📅 Book Appointment"}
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
            <div className="flex items-center gap-2">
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
                className="inline-flex items-center gap-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 text-xs font-medium transition cursor-pointer"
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
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-bold text-slate-900 tracking-wider break-all">
                {method.iban}
              </span>
              <button
                type="button"
                onClick={() =>
                  handleCopy(method.iban || "", `iban-${method.id}`)
                }
                className="inline-flex items-center gap-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 text-xs font-medium transition cursor-pointer shrink-0"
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
