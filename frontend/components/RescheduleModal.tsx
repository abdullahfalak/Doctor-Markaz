"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { API_URL, formatDate, formatTime } from "@/lib/api";

export type RescheduleTargetAppointment = {
  id: number;
  doctor_id?: number;
  doctor_name?: string;
  patient_name?: string;
  appointment_date: string;
  appointment_time: string;
};

type AvailabilitySlot = {
  day_of_week: number;
  start_time: string;
  end_time: string;
  is_available: boolean;
};

type RescheduleModalProps = {
  isOpen: boolean;
  onClose: () => void;
  appointment: RescheduleTargetAppointment | null;
  role: "patient" | "doctor";
  onRescheduled: () => void | Promise<void>;
};

function getTodayPktString(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }
}

function getCurrentPktMinutes(): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Karachi",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date());
    const [h, m] = parts.split(":").map(Number);
    return h * 60 + m;
  } catch {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }
}

export function RescheduleModal({
  isOpen,
  onClose,
  appointment,
  role,
  onRescheduled,
}: RescheduleModalProps) {
  const [availability, setAvailability] = useState<AvailabilitySlot[]>([]);
  const [loadingAvailability, setLoadingAvailability] = useState(false);
  const [bookedSlots, setBookedSlots] = useState<string[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [newDate, setNewDate] = useState("");
  const [newTime, setNewTime] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const todayPkt = getTodayPktString();
  const doctorId = appointment?.doctor_id;

  useEffect(() => {
    if (!isOpen || !appointment) return;

    setNewDate("");
    setNewTime("");
    setBookedSlots([]);
    setError("");
    setSuccess("");

    if (!doctorId) {
      setError("Doctor reference missing for this appointment.");
      return;
    }

    const loadAvailability = async () => {
      try {
        setLoadingAvailability(true);
        const res = await fetch(`${API_URL}/api/doctors/${doctorId}/availability`);
        const data = await res.json();
        if (res.ok && data.success) {
          setAvailability(data.availability || []);
        } else {
          setError(data.message || "Could not load doctor availability.");
        }
      } catch {
        setError("Unable to load doctor schedule.");
      } finally {
        setLoadingAvailability(false);
      }
    };

    loadAvailability();
  }, [isOpen, appointment, doctorId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [isOpen, submitting, onClose]);

  const selectedDayAvailability = useMemo(() => {
    if (!newDate) return null;
    const dayOfWeek = new Date(`${newDate}T00:00:00`).getDay();
    return availability.find((a) => a.day_of_week === dayOfWeek && a.is_available) || null;
  }, [newDate, availability]);

  const availableSlots = useMemo(() => {
    if (!selectedDayAvailability || !newDate) return [];

    const start = selectedDayAvailability.start_time.slice(0, 5);
    const end = selectedDayAvailability.end_time.slice(0, 5);
    const [startH, startM] = start.split(":").map(Number);
    const [endH, endM] = end.split(":").map(Number);

    let mins = startH * 60 + startM;
    const endMins = endH * 60 + endM;
    const isToday = newDate === todayPkt;
    const currentPktMins = getCurrentPktMinutes();
    const currentApptDate = appointment?.appointment_date?.split("T")[0] || "";
    const currentApptTime = appointment?.appointment_time?.slice(0, 5) || "";

    const slots: string[] = [];
    while (mins < endMins) {
      const hh = String(Math.floor(mins / 60)).padStart(2, "0");
      const mm = String(mins % 60).padStart(2, "0");
      const slot = `${hh}:${mm}`;

      const isBooked = bookedSlots.includes(slot);
      const isSameSlot = newDate === currentApptDate && slot === currentApptTime;
      const isPastToday = isToday && mins <= currentPktMins;

      if (!isBooked && !isSameSlot && !isPastToday) {
        slots.push(slot);
      }
      mins += 30;
    }
    return slots;
  }, [selectedDayAvailability, newDate, bookedSlots, todayPkt, appointment]);

  const handleDateChange = async (selectedDate: string) => {
    setNewDate(selectedDate);
    setNewTime("");
    setError("");
    setBookedSlots([]);

    if (!selectedDate || !doctorId) return;

    const dayOfWeek = new Date(`${selectedDate}T00:00:00`).getDay();
    const hasDay = availability.some((a) => a.day_of_week === dayOfWeek && a.is_available);
    if (!hasDay) {
      setError("Doctor is not available on the selected day.");
      return;
    }

    try {
      setLoadingSlots(true);
      const res = await fetch(`${API_URL}/api/doctors/${doctorId}/booked-slots?date=${selectedDate}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setBookedSlots(data.booked_slots || []);
      }
    } catch {
      setError("Failed to verify booked slots for selected date.");
    } finally {
      setLoadingSlots(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!appointment || !newDate || !newTime) {
      setError("Please select a new date and time slot.");
      return;
    }

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      setError("Please sign in again.");
      return;
    }

    const endpoint =
      role === "doctor"
        ? `${API_URL}/api/doctor/appointments/${appointment.id}/reschedule`
        : `${API_URL}/api/appointments/${appointment.id}/reschedule`;

    try {
      setSubmitting(true);
      setError("");
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          appointment_date: newDate,
          appointment_time: newTime,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.message || "Could not reschedule appointment.");
        return;
      }

      setSuccess("Appointment rescheduled successfully!");
      await onRescheduled();
      setTimeout(() => {
        onClose();
      }, 600);
    } catch {
      setError("Unable to connect to server.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen || !appointment) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-xs"
      onClick={() => !submitting && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="reschedule-modal-title"
    >
      <div
        className="w-full max-w-md rounded-2xl sm:rounded-3xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <span className="inline-flex items-center rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#0F766E]">
              Reschedule Consultation
            </span>
            <h2 id="reschedule-modal-title" className="mt-1.5 text-lg font-extrabold text-[#1E293B]">
              {role === "doctor"
                ? `Reschedule ${appointment.patient_name || "Patient"}`
                : `Reschedule ${appointment.doctor_name || "Doctor"}`}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Current slot: <strong className="text-slate-700">{formatDate(appointment.appointment_date)} at {formatTime(appointment.appointment_time)}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="text-xs font-bold text-slate-400 hover:text-slate-600 px-2 py-1 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
              ⚠️ {error}
            </div>
          )}

          {success && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
              ✓ {success}
            </div>
          )}

          <div>
            <label htmlFor="reschedule-date" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              Select New Date (PKT)
            </label>
            <input
              id="reschedule-date"
              type="date"
              min={todayPkt}
              value={newDate}
              disabled={loadingAvailability || submitting}
              onChange={(e) => handleDateChange(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-base sm:text-sm text-slate-800 focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100"
              required
            />
          </div>

          <div>
            <label htmlFor="reschedule-time" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
              Select New Available Time Slot
            </label>
            {loadingSlots ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-500">
                Checking booked slots...
              </div>
            ) : (
              <select
                id="reschedule-time"
                value={newTime}
                disabled={!newDate || availableSlots.length === 0 || submitting}
                onChange={(e) => setNewTime(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-base sm:text-sm text-slate-800 focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100 disabled:text-slate-400"
                required
              >
                <option value="">
                  {!newDate
                    ? "Choose a date first"
                    : availableSlots.length === 0
                    ? "No free slots on this date"
                    : "Choose time slot"}
                </option>
                {availableSlots.map((slot) => (
                  <option key={slot} value={slot}>
                    {formatTime(slot)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="w-full sm:w-auto sm:px-5 min-h-[44px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !newDate || !newTime}
              className="w-full sm:flex-1 min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm transition disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "Rescheduling..." : "Confirm Reschedule"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
