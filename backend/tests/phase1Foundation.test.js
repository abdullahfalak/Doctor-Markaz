const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Module = require("node:module");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const {
  normalizePakistaniPhone,
  getPhoneLookupCandidates,
  validateRegistrationInput,
  validateLoginInput,
  validatePatientProfileInput,
  validateAreaName,
} = require("../validation");

/* ============================================================
   UNIT TESTS: PHONE NORMALIZATION, AUTH & FIELD VALIDATORS
   ============================================================ */

test("normalizePakistaniPhone accepts valid PK mobile formats and rejects invalid ones", () => {
  assert.deepEqual(normalizePakistaniPhone("03001234567"), { ok: true, phone: "03001234567" });
  assert.deepEqual(normalizePakistaniPhone("+923001234567"), { ok: true, phone: "03001234567" });
  assert.deepEqual(normalizePakistaniPhone("92 300-1234567"), { ok: true, phone: "03001234567" });
  assert.deepEqual(normalizePakistaniPhone("0092 (301) 987-6543"), { ok: true, phone: "03019876543" });

  assert.equal(normalizePakistaniPhone("").ok, false);
  assert.equal(normalizePakistaniPhone("   ").ok, false);
  assert.equal(normalizePakistaniPhone("030012345").ok, false);
  assert.equal(normalizePakistaniPhone("04001234567").ok, false);
  assert.equal(normalizePakistaniPhone("+14155552671").ok, false);
  assert.equal(normalizePakistaniPhone("0300abc4567").ok, false);
});

test("getPhoneLookupCandidates preserves legacy inputs and expands PK variants", () => {
  const pkVariants = getPhoneLookupCandidates("+92 300-1234567");
  assert.ok(pkVariants.includes("+92 300-1234567"));
  assert.ok(pkVariants.includes("03001234567"));
  assert.ok(pkVariants.includes("+923001234567"));
  assert.ok(pkVariants.includes("923001234567"));
  assert.ok(pkVariants.includes("00923001234567"));

  // Legacy 9-digit number (e.g. non-03 existing doctor account) still returns exact candidate
  const legacyVariants = getPhoneLookupCandidates(" 123456789 ");
  assert.deepEqual(legacyVariants, ["123456789"]);
});

test("validateRegistrationInput enforces password rules and optional email", () => {
  const valid = validateRegistrationInput({
    name: "  Ayesha Khan ",
    phone: "+92 311 5556677",
    email: "  Ayesha@Example.COM ",
    password: "secret123",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.name, "Ayesha Khan");
  assert.equal(valid.phone, "03115556677");
  assert.equal(valid.email, "ayesha@example.com");

  assert.equal(
    validateRegistrationInput({ name: "Ayesha", phone: "03115556677", password: "12345" }).ok,
    false
  );
  assert.equal(
    validateRegistrationInput({ name: "Ayesha", phone: "03115556677", password: "      " }).ok,
    false
  );
  assert.equal(
    validateRegistrationInput({ name: "Ayesha", phone: "03115556677", password: "a".repeat(129) }).ok,
    false
  );
  assert.equal(
    validateRegistrationInput({ name: "A", phone: "03115556677", password: "secret123" }).ok,
    false
  );
});

test("validatePatientProfileInput validates DOB, gender, and address safely", () => {
  const okRes = validatePatientProfileInput(
    {
      name: "Bilal Ahmed",
      phone: "0300-1112233",
      email: "bilal@test.pk",
      date_of_birth: "1996-05-14",
      gender: "Prefer not to say",
      address: "  House 12, Hayatabad Phase 2  ",
    },
    { todayDateStr: "2026-12-08" }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.phone, "03001112233");
  assert.equal(okRes.date_of_birth, "1996-05-14");
  assert.equal(okRes.gender, "prefer_not_to_say");
  assert.equal(okRes.address, "House 12, Hayatabad Phase 2");

  // Impossible calendar date
  assert.equal(
    validatePatientProfileInput(
      { name: "Bilal", phone: "03001112233", date_of_birth: "2025-02-30" },
      { todayDateStr: "2026-12-08" }
    ).ok,
    false
  );
  // Future DOB
  assert.equal(
    validatePatientProfileInput(
      { name: "Bilal", phone: "03001112233", date_of_birth: "2026-12-09" },
      { todayDateStr: "2026-12-08" }
    ).ok,
    false
  );
  // Invalid gender
  assert.equal(
    validatePatientProfileInput({
      name: "Bilal",
      phone: "03001112233",
      gender: "invalid_option",
    }).ok,
    false
  );
  // Omitted fields are preserved (provided = false), while null / "" explicitly clear (provided = true, value = null)
  const omittedFields = validatePatientProfileInput({
    name: "Bilal Ahmed",
    phone: "03001112233",
  });
  assert.equal(omittedFields.ok, true);
  assert.equal(omittedFields.hasDateOfBirth, false);
  assert.equal(omittedFields.hasGender, false);
  assert.equal(omittedFields.hasAddress, false);

  const clearedFields = validatePatientProfileInput({
    name: "Bilal Ahmed",
    phone: "03001112233",
    date_of_birth: null,
    gender: "",
    address: "   ",
  });
  assert.equal(clearedFields.ok, true);
  assert.equal(clearedFields.hasDateOfBirth, true);
  assert.equal(clearedFields.date_of_birth, null);
  assert.equal(clearedFields.hasGender, true);
  assert.equal(clearedFields.gender, null);
  assert.equal(clearedFields.hasAddress, true);
  assert.equal(clearedFields.address, null);

  // Excessive address
  assert.equal(
    validatePatientProfileInput({
      name: "Bilal",
      phone: "03001112233",
      address: "x".repeat(501),
    }).ok,
    false
  );
});

test("validateAreaName rejects blank/too-short/too-long names and collapses extra spaces", () => {
  assert.equal(validateAreaName("").ok, false);
  assert.equal(validateAreaName("A").ok, false);
  assert.equal(validateAreaName("X".repeat(101)).ok, false);
  assert.deepEqual(validateAreaName("  University   Road "), { ok: true, name: "University Road" });
});

/* ============================================================
   ISOLATED EXPRESS ROUTE INTEGRATION TESTS (MOCKED PG POOL)
   Zero queries or mutations against production/Neon DB.
   ============================================================ */

function createInMemoryState() {
  const pwHash = bcrypt.hashSync("Password123!", 4);
  return {
    nextUserId: 100,
    nextPatientId: 100,
    nextAreaId: 10,
    nextApptId: 100,
    users: [
      {
        id: 1,
        name: "Dr. Tariq",
        email: "tariq@markaz.pk",
        phone: "03009998877",
        password: pwHash,
        role: "doctor",
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 2,
        name: "Patient One",
        email: "p1@markaz.pk",
        phone: "03001234567",
        password: pwHash,
        role: "patient",
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 3,
        name: "Patient Two",
        email: "p2@markaz.pk",
        phone: "03017654321",
        password: pwHash,
        role: "patient",
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 4,
        name: "Admin User",
        email: "admin@markaz.pk",
        phone: "03000000001",
        password: pwHash,
        role: "admin",
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 5,
        name: "Legacy Doctor",
        email: null,
        phone: "123456789",
        password: pwHash,
        role: "doctor",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    patients: [
      { id: 1, user_id: 2, date_of_birth: null, gender: null, address: null },
      { id: 2, user_id: 3, date_of_birth: "1990-01-15", gender: "female", address: "Saddar, Peshawar" },
    ],
    specializations: [{ id: 1, name: "Cardiology" }],
    areas: [
      { id: 1, name: "Hayatabad", latitude: 33.99, longitude: 71.44, created_at: "2026-01-01T00:00:00Z" },
      { id: 2, name: "Saddar", latitude: 34.0, longitude: 71.54, created_at: "2026-01-01T00:00:00Z" },
    ],
    doctors: [
      {
        id: 1,
        user_id: 1,
        specialization_id: 1,
        area_id: 1,
        qualification: "MBBS, FCPS",
        experience: 8,
        consultation_fee: 1500,
        clinic_name: "Markaz Heart Clinic",
        address: "Phase 4, Hayatabad",
        bio: "Cardiologist",
        profile_image: null,
        is_verified: true,
        verification_status: "approved",
        supports_video: false,
      },
    ],
    doctor_availability: [
      { doctor_id: 1, day_of_week: 0, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
      { doctor_id: 1, day_of_week: 1, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
      { doctor_id: 1, day_of_week: 2, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
      { doctor_id: 1, day_of_week: 3, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
      { doctor_id: 1, day_of_week: 4, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
      { doctor_id: 1, day_of_week: 5, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
      { doctor_id: 1, day_of_week: 6, start_time: "09:00:00", end_time: "17:00:00", is_available: true },
    ],
    appointments: [],
    notifications: [],
    queryLog: [],
    injectAreaDeleteError: false,
  };
}

function createMockPool(state) {
  async function runQuery(sql, params = []) {
    const q = sql.replace(/\s+/g, " ").trim();

    // Active session state check (middleware session validation does not affect business queryLog assertions)
    if (q.includes("FROM public.users u LEFT JOIN public.doctors d ON d.user_id = u.id")) {
      const [userId] = params;
      const u = state.users.find((x) => x.id === userId);
      if (!u) return { rows: [] };
      const d = state.doctors.find((x) => x.user_id === userId);
      return {
        rows: [
          {
            id: u.id,
            role: u.role,
            password_hash: u.password || null,
            token_version: null,
            doctor_verification_status: d?.verification_status || (d?.is_verified ? "approved" : null),
          },
        ],
      };
    }

    state.queryLog.push(q);

    if (/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_xact_lock)/i.test(q)) {
      return { rows: [] };
    }

    if (
      q.includes("SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status") &&
      q.includes("FROM doctors WHERE user_id = $1")
    ) {
      const [userId] = params;
      const d = state.doctors.find((x) => x.user_id === userId);
      return {
        rows: d
          ? [
              {
                id: d.id,
                is_verified: Boolean(d.is_verified),
                verification_status: d.verification_status || (d.is_verified ? "approved" : "pending"),
              },
            ]
          : [],
      };
    }

    // AUTH LOGIN lookup
    if (q.includes("SELECT id, name, email, phone, password, role FROM users WHERE phone = ANY($1::text[])")) {
      const [candidates] = params;
      return { rows: state.users.filter((u) => candidates.includes(u.phone)).map((u) => ({ ...u })) };
    }

    // AUTH REGISTER duplicate check
    if (q.includes("FROM users WHERE phone = ANY($1::text[])")) {
      const [candidates, email] = params;
      const rows = state.users
        .filter(
          (u) =>
            candidates.includes(u.phone) ||
            (email && u.email && u.email.toLowerCase() === String(email).toLowerCase())
        )
        .map((u) => ({ ...u }));
      return { rows };
    }

    // AUTH INSERT user
    if (q.startsWith("INSERT INTO users (name, email, phone, password, role)")) {
      const [name, email, phone, password] = params;
      const user = {
        id: ++state.nextUserId,
        name,
        email,
        phone,
        password,
        role: "patient",
        created_at: new Date().toISOString(),
      };
      state.users.push(user);
      return {
        rows: [{ id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role }],
      };
    }

    // INSERT patients (register)
    if (q.startsWith("INSERT INTO patients (user_id)")) {
      const [userId] = params;
      state.patients.push({
        id: ++state.nextPatientId,
        user_id: userId,
        date_of_birth: null,
        gender: null,
        address: null,
      });
      return { rows: [] };
    }

    // AUTH LOGIN lookup handled above (clone rows so `delete user.password` never mutates mock state).

    // GET /api/patient/profile
    if (q.includes("FROM public.users u LEFT JOIN public.patients p ON p.user_id = u.id")) {
      const [userId] = params;
      const u = state.users.find((x) => x.id === userId && x.role === "patient");
      if (!u) return { rows: [] };
      const p = state.patients.find((x) => x.user_id === userId) || {};
      return {
        rows: [
          {
            id: u.id,
            name: u.name,
            email: u.email,
            phone: u.phone,
            role: u.role,
            created_at: u.created_at,
            date_of_birth: p.date_of_birth ?? null,
            gender: p.gender ?? null,
            address: p.address ?? null,
          },
        ],
      };
    }

    // PUT /api/patient/profile lock + dup + update
    if (
      q.includes("FROM public.users") &&
      q.includes("WHERE id = $1 AND role = 'patient'") &&
      q.includes("FOR UPDATE")
    ) {
      const [userId] = params;
      const u = state.users.find((x) => x.id === userId && x.role === "patient");
      return { rows: u ? [{ id: u.id, password: u.password }] : [] };
    }

    if (q.includes("SELECT id FROM public.users WHERE phone = ANY($1::text[]) AND id <> $2")) {
      const [candidates, userId] = params;
      return { rows: state.users.filter((x) => candidates.includes(x.phone) && x.id !== userId) };
    }

    if (q.includes("SELECT id FROM public.users WHERE email IS NOT NULL AND LOWER(email) = LOWER($1) AND id <> $2")) {
      const [email, userId] = params;
      return {
        rows: state.users.filter(
          (x) => x.email && x.email.toLowerCase() === email.toLowerCase() && x.id !== userId
        ),
      };
    }

    if (q.startsWith("UPDATE public.users SET name = $1, email = $2, phone = $3 WHERE id = $4 AND role = 'patient'")) {
      const [name, email, phone, userId] = params;
      const u = state.users.find((x) => x.id === userId && x.role === "patient");
      if (!u) return { rows: [] };
      u.name = name;
      u.email = email;
      u.phone = phone;
      return {
        rows: [
          {
            id: u.id,
            name: u.name,
            email: u.email,
            phone: u.phone,
            role: u.role,
            created_at: u.created_at,
          },
        ],
      };
    }

    if (q.includes("FROM public.patients") && q.includes("WHERE user_id = $1") && q.includes("FOR UPDATE")) {
      const [userId] = params;
      const p = state.patients.find((x) => x.user_id === userId);
      return {
        rows: p
          ? [
              {
                id: p.id,
                date_of_birth: p.date_of_birth,
                gender: p.gender,
                address: p.address,
              },
            ]
          : [],
      };
    }

    if (q.startsWith("UPDATE public.patients SET date_of_birth = $1, gender = $2, address = $3 WHERE user_id = $4")) {
      const [dob, gender, address, userId] = params;
      const p = state.patients.find((x) => x.user_id === userId);
      p.date_of_birth = dob;
      p.gender = gender;
      p.address = address;
      return { rows: [{ date_of_birth: p.date_of_birth, gender: p.gender, address: p.address }] };
    }

    if (q.startsWith("INSERT INTO public.patients (user_id, date_of_birth, gender, address)")) {
      const [userId, dob, gender, address] = params;
      const p = {
        id: ++state.nextPatientId,
        user_id: userId,
        date_of_birth: dob,
        gender,
        address,
      };
      state.patients.push(p);
      return { rows: [{ date_of_birth: p.date_of_birth, gender: p.gender, address: p.address }] };
    }

    // AREAS routes
    if (
      q.includes("SELECT * FROM areas ORDER BY name ASC") ||
      q.includes("FROM areas ORDER BY name ASC") ||
      q.includes("FROM areas WHERE LOWER(TRIM(name)) <> ALL($1::text[]) ORDER BY name ASC")
    ) {
      const blocked = Array.isArray(params?.[0]) ? params[0] : [];
      return {
        rows: [...state.areas]
          .filter((a) => !blocked.includes(a.name.trim().toLowerCase()))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    }

    if (q.includes("SELECT id FROM areas WHERE LOWER(name) = LOWER($1) AND id <> $2")) {
      const [name, areaId] = params;
      return {
        rows: state.areas.filter((a) => a.name.toLowerCase() === name.toLowerCase() && a.id !== areaId),
      };
    }

    if (q.includes("SELECT id FROM areas WHERE LOWER(name) = LOWER($1) LIMIT 1")) {
      const [name] = params;
      return { rows: state.areas.filter((a) => a.name.toLowerCase() === name.toLowerCase()) };
    }

    if (q.startsWith("INSERT INTO areas (name)")) {
      const [name] = params;
      const area = {
        id: ++state.nextAreaId,
        name,
        latitude: null,
        longitude: null,
        created_at: new Date().toISOString(),
      };
      state.areas.push(area);
      return { rows: [area] };
    }

    if (q.includes("SELECT id FROM areas WHERE id = $1 LIMIT 1") || q.includes("SELECT id, name FROM areas WHERE id = $1 LIMIT 1")) {
      const [areaId] = params;
      const area = state.areas.find((a) => a.id === areaId);
      return { rows: area ? [{ id: area.id, name: area.name }] : [] };
    }

    if (q.startsWith("UPDATE areas SET name = $1 WHERE id = $2")) {
      const [name, areaId] = params;
      const area = state.areas.find((a) => a.id === areaId);
      if (!area) return { rows: [] };
      area.name = name;
      return { rows: [area] };
    }

    if (q.includes("SELECT id, name FROM areas WHERE id = $1 FOR UPDATE")) {
      const [areaId] = params;
      const area = state.areas.find((a) => a.id === areaId);
      return { rows: area ? [{ id: area.id, name: area.name }] : [] };
    }

    if (q.includes("SELECT COUNT(*)::int AS count FROM doctors WHERE area_id = $1")) {
      const [areaId] = params;
      const count = state.doctors.filter((d) => d.area_id === areaId).length;
      return { rows: [{ count }] };
    }

    if (q.startsWith("DELETE FROM areas WHERE id = $1 RETURNING id, name")) {
      if (state.injectAreaDeleteError) {
        const err = new Error("Simulated DB delete failure");
        err.code = "XX000";
        throw err;
      }
      const [areaId] = params;
      const idx = state.areas.findIndex((a) => a.id === areaId);
      if (idx === -1) return { rows: [] };
      const [removed] = state.areas.splice(idx, 1);
      return { rows: [{ id: removed.id, name: removed.name }] };
    }

    // PUBLIC DOCTOR SEARCH
    if (q.includes("FROM doctors JOIN users ON doctors.user_id = users.id")) {
      const rows = state.doctors
        .filter((d) => d.is_verified)
        .map((d) => {
          const u = state.users.find((x) => x.id === d.user_id);
          const s = state.specializations.find((x) => x.id === d.specialization_id);
          const a = state.areas.find((x) => x.id === d.area_id);
          return {
            id: d.id,
            name: u.name,
            specialization: s.name,
            area: a.name,
            qualification: d.qualification,
            experience: d.experience,
            consultation_fee: d.consultation_fee,
            clinic_name: d.clinic_name,
            address: d.address,
            profile_image: d.profile_image,
            supports_video: d.supports_video,
            accepting_appointments: true,
            avg_consultation_minutes: 15,
            is_clinic_open: false,
            current_serving_token: null,
            waiting_count: 0,
            in_consultation_count: 0,
            average_rating: "0.0",
            total_reviews: 0,
          };
        });
      return { rows };
    }

    if (q.includes("FROM doctor_availability WHERE doctor_id = ANY($1::integer[])")) {
      const [docIds] = params;
      return {
        rows: state.doctor_availability.filter((x) => docIds.includes(x.doctor_id) && x.is_available),
      };
    }

    if (q.includes("FROM generate_series(0, $1::integer - 1)")) {
      return { rows: [{ today_pkt: "2026-12-11", now_time_pkt: "10:00:00", today_dow: 5, window_days: [] }] };
    }

    if (q.includes("FROM appointments WHERE doctor_id = ANY($1::integer[])")) {
      return { rows: [] };
    }

    // APPOINTMENT BOOKING MOCK PATHS
    if (q.includes("SELECT id FROM patients WHERE user_id = $1") && !q.includes("FOR UPDATE")) {
      const [userId] = params;
      const p = state.patients.find((x) => x.user_id === userId);
      return { rows: p ? [{ id: p.id }] : [] };
    }

    if (
      q.includes("FROM doctors WHERE id = $1") &&
      q.includes("verification_status")
    ) {
      const [docId] = params;
      const d = state.doctors.find((x) => x.id === docId);
      if (!d) return { rows: [] };
      const status = d.verification_status || "approved";
      if (q.includes("AND is_verified = TRUE") && (!d.is_verified || status !== "approved")) {
        return { rows: [] };
      }
      return {
        rows: [
          {
            id: d.id,
            is_verified: d.is_verified,
            verification_status: status,
            supports_video: d.supports_video,
          },
        ],
      };
    }

    if (
      q.includes("SELECT $1::date >= CURRENT_DATE AS is_future_or_today") ||
      q.includes("IS_FUTURE_OR_TODAY") ||
      q.includes("AS is_future_or_today") ||
      q.includes("AS is_future_slot")
    ) {
      return { rows: [{ is_future_or_today: true, is_future_slot: true }] };
    }

    if (q.includes("SELECT EXTRACT(DOW FROM $1::date)::int AS day_of_week")) {
      const [dateStr, timeStr] = params;
      const d = new Date(`${dateStr}T00:00:00Z`);
      return {
        rows: [
          {
            day_of_week: d.getUTCDay(),
            is_past_date: false,
            is_today: false,
            current_time_pkt: "08:00:00",
            is_past_time_today: false,
            normalized_time: `${String(timeStr).slice(0, 5)}:00`,
          },
        ],
      };
    }

    if (q.includes("FROM doctor_availability WHERE doctor_id = $1 AND day_of_week = EXTRACT(DOW FROM $2::date)::integer")) {
      const [docId, dateStr, timeStr] = params;
      const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
      const rows = state.doctor_availability.filter(
        (x) =>
          x.doctor_id === docId &&
          x.day_of_week === dow &&
          x.is_available &&
          x.start_time.slice(0, 5) <= String(timeStr).slice(0, 5) &&
          x.end_time.slice(0, 5) > String(timeStr).slice(0, 5)
      );
      return { rows };
    }

    if (q.includes("SELECT id FROM appointments WHERE doctor_id = $1 AND appointment_date = $2::date AND appointment_time = $3::time")) {
      const [docId, dateStr, timeStr] = params;
      return {
        rows: state.appointments.filter(
          (a) =>
            a.doctor_id === docId &&
            a.appointment_date === dateStr &&
            String(a.appointment_time).slice(0, 5) === String(timeStr).slice(0, 5) &&
            ["pending", "confirmed"].includes(a.status)
        ),
      };
    }

    if (q.includes("SELECT token_number FROM appointments WHERE doctor_id = $1 AND appointment_date = $2::date")) {
      const [docId, dateStr, tok] = params;
      return {
        rows: state.appointments.filter(
          (a) => a.doctor_id === docId && a.appointment_date === dateStr && String(a.token_number) === tok
        ),
      };
    }

    if (q.includes("FROM appointments WHERE doctor_id = $1 AND appointment_date = $2::date")) {
      const [docId, dateStr] = params;
      if (q.includes("COALESCE(MAX(token_number), 0)")) {
        const count = state.appointments.filter(
          (a) => a.doctor_id === docId && a.appointment_date === dateStr
        ).length;
        return { rows: [{ next_token: count + 1 }] };
      }
      return {
        rows: state.appointments.filter(
          (a) =>
            a.doctor_id === docId &&
            a.appointment_date === dateStr &&
            ["pending", "confirmed"].includes(a.status)
        ),
      };
    }

    if (q.startsWith("INSERT INTO appointments")) {
      const [patientId, doctorId, appointmentDate, appointmentTime, reason, tokenNumber, consultationMode] = params;
      const appt = {
        id: ++state.nextApptId,
        patient_id: patientId,
        doctor_id: doctorId,
        appointment_date: appointmentDate,
        appointment_time: appointmentTime,
        status: "pending",
        reason,
        token_number: tokenNumber,
        queue_status: "booked",
        consultation_mode: consultationMode,
        video_provider: null,
        video_room_name: null,
        video_call_status: "not_started",
      };
      state.appointments.push(appt);
      return { rows: [appt] };
    }

    if (q.includes("FROM public.appointments a") || q.includes("FROM appointments a") || q.includes("FROM users u") || q.startsWith("INSERT INTO notifications")) {
      return { rows: [] };
    }

    throw new Error(`Unhandled mock SQL query: ${q}`);
  }

  return {
    on: () => {},
    query: runQuery,
    connect: async () => ({
      query: runQuery,
      release: () => {},
    }),
  };
}

function loadServerWithMockDb(state) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = "test-only-ephemeral-secret-not-for-prod";
  process.env.NODE_ENV = "test";

  const mockPool = createMockPool(state);
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "pg") {
      return {
        Pool: function MockPool() {
          return mockPool;
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };

  try {
    const serverPath = require.resolve("../server");
    delete require.cache[serverPath];
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

async function apiJson(baseUrl, path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  return { status: res.status, data };
}

test("Phase 1A Express API suite (auth, patient profile, admin areas, doctor search & booking)", async (t) => {
  const state = createInMemoryState();
  const { app } = loadServerWithMockDb(state);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(() => new Promise((resolve) => server.close(resolve)));

  // 1. Existing patient login still works (standard 03... & variant +92... formatting)
  let patient1Token;
  await t.test("existing patient login works with 03... and formatted +92/hyphen variants", async () => {
    const r1 = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03001234567", password: "Password123!" },
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.data.success, true);
    assert.equal(r1.data.user.phone, "03001234567");
    assert.equal("password" in r1.data.user, false);
    patient1Token = r1.data.token;

    const r2 = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: " +92 300-1234567 ", password: "Password123!" },
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.user.id, 2);
  });

  // 2. Legacy non-03 account is NOT locked out
  await t.test("legacy 9-digit user account is not locked out of login", async () => {
    const res = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "123456789", password: "Password123!" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.id, 5);
    assert.equal(res.data.user.role, "doctor");
  });

  // 3. New registration normalizes phone, enforces password policy, and blocks cross-format duplicates
  await t.test("registration validates phone & password and normalizes +923... to 03...", async () => {
    const badPhone = await apiJson(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { name: "New Patient", phone: "04123456789", password: "Password123!" },
    });
    assert.equal(badPhone.status, 400);

    const badPass = await apiJson(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { name: "New Patient", phone: "03219876543", password: "   " },
    });
    assert.equal(badPass.status, 400);

    const shortPass = await apiJson(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { name: "New Patient", phone: "03219876543", password: "123" },
    });
    assert.equal(shortPass.status, 400);

    const dupVariant = await apiJson(baseUrl, "/api/auth/register", {
      method: "POST",
      body: { name: "Dup User", phone: "+923001234567", password: "Password123!" },
    });
    assert.equal(dupVariant.status, 409);

    const okReg = await apiJson(baseUrl, "/api/auth/register", {
      method: "POST",
      body: {
        name: "Sana Gul",
        phone: "+92 321-9876543",
        email: "Sana@Example.com",
        password: "StrongPassword1!",
      },
    });
    assert.equal(okReg.status, 201);
    assert.equal(okReg.data.user.phone, "03219876543");
    assert.equal(okReg.data.user.email, "sana@example.com");
  });

  // 4. Patient profile DOB, gender, and address update & persistence + ownership guard
  await t.test("patient can update own DOB, gender, and address; cannot affect other patients", async () => {
    // Update profile for Patient One (id=2), attempting to pass another user's id in body
    const putRes = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patient1Token,
      body: {
        id: 3,
        user_id: 3,
        name: "Patient One Updated",
        phone: "+923001234567",
        email: "p1@markaz.pk",
        date_of_birth: "1994-08-19",
        gender: "Male",
        address: "Phase 3, Hayatabad, Peshawar",
      },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.data.profile.date_of_birth, "1994-08-19");
    assert.equal(putRes.data.profile.gender, "male");
    assert.equal(putRes.data.profile.address, "Phase 3, Hayatabad, Peshawar");
    assert.equal("password" in putRes.data.profile, false);

    // Patient Two's profile must remain completely untouched
    const p2 = state.patients.find((x) => x.user_id === 3);
    assert.equal(p2.date_of_birth, "1990-01-15");
    assert.equal(p2.gender, "female");
    assert.equal(p2.address, "Saddar, Peshawar");

    // Simulate page refresh -> GET /api/patient/profile returns persisted values
    const getRes = await apiJson(baseUrl, "/api/patient/profile", {
      method: "GET",
      token: patient1Token,
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.profile.name, "Patient One Updated");
    assert.equal(getRes.data.profile.date_of_birth, "1994-08-19");
    assert.equal(getRes.data.profile.gender, "male");
    assert.equal(getRes.data.profile.address, "Phase 3, Hayatabad, Peshawar");
    assert.equal("password" in getRes.data.profile, false);

    // H1: Omitting DOB, gender, and address preserves existing values
    const omitAllRes = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patient1Token,
      body: {
        id: 3,
        user_id: 3,
        patient_id: 2,
        name: "Patient One Partial",
        phone: "03001234567",
        email: "p1@markaz.pk",
      },
    });
    assert.equal(omitAllRes.status, 200);
    assert.equal(omitAllRes.data.profile.name, "Patient One Partial");
    assert.equal(omitAllRes.data.profile.date_of_birth, "1994-08-19");
    assert.equal(omitAllRes.data.profile.gender, "male");
    assert.equal(omitAllRes.data.profile.address, "Phase 3, Hayatabad, Peshawar");

    // H1: Updating only address preserves DOB and gender
    const updateAddressOnlyRes = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patient1Token,
      body: {
        name: "Patient One Partial",
        phone: "03001234567",
        email: "p1@markaz.pk",
        address: "University Town, Peshawar",
      },
    });
    assert.equal(updateAddressOnlyRes.status, 200);
    assert.equal(updateAddressOnlyRes.data.profile.date_of_birth, "1994-08-19");
    assert.equal(updateAddressOnlyRes.data.profile.gender, "male");
    assert.equal(updateAddressOnlyRes.data.profile.address, "University Town, Peshawar");

    // H1: Explicitly clearing gender (empty string) and address (null) clears them while keeping omitted DOB
    const clearExplicitRes = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patient1Token,
      body: {
        name: "Patient One Partial",
        phone: "03001234567",
        email: "p1@markaz.pk",
        gender: "",
        address: null,
      },
    });
    assert.equal(clearExplicitRes.status, 200);
    assert.equal(clearExplicitRes.data.profile.date_of_birth, "1994-08-19");
    assert.equal(clearExplicitRes.data.profile.gender, null);
    assert.equal(clearExplicitRes.data.profile.address, null);

    // Invalid DOB rejected and preserves existing DB DOB
    const badDob = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patient1Token,
      body: {
        name: "Patient One Partial",
        phone: "03001234567",
        date_of_birth: "2099-01-01",
      },
    });
    assert.equal(badDob.status, 400);

    // Invalid gender rejected
    const badGender = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patient1Token,
      body: {
        name: "Patient One Partial",
        phone: "03001234567",
        gender: "unknown_value",
      },
    });
    assert.equal(badGender.status, 400);

    // Verify Patient Two remained completely untouched through all updates
    const p2After = state.patients.find((x) => x.user_id === 3);
    assert.equal(p2After.date_of_birth, "1990-01-15");
    assert.equal(p2After.gender, "female");
    assert.equal(p2After.address, "Saddar, Peshawar");

    // Non-patient cannot call patient profile endpoint
    const doctorToken = jwt.sign(
      { id: 1, name: "Dr. Tariq", phone: "03009998877", role: "doctor" },
      process.env.JWT_SECRET
    );
    const nonPatient = await apiJson(baseUrl, "/api/patient/profile", {
      method: "GET",
      token: doctorToken,
    });
    assert.equal(nonPatient.status, 403);
  });

  // 5. Admin areas edit & delete authorization, duplicate rejection, and in-use protection
  await t.test("admin areas edit/delete enforces RBAC, duplicates, and reference checks", async () => {
    const adminToken = jwt.sign(
      { id: 4, name: "Admin User", phone: "03000000001", role: "admin" },
      process.env.JWT_SECRET
    );

    // Non-admin blocked
    const patientEdit = await apiJson(baseUrl, "/api/admin/areas/2", {
      method: "PUT",
      token: patient1Token,
      body: { name: "Hacked Area" },
    });
    assert.equal(patientEdit.status, 403);

    const patientDel = await apiJson(baseUrl, "/api/admin/areas/2", {
      method: "DELETE",
      token: patient1Token,
    });
    assert.equal(patientDel.status, 403);

    // Duplicate area name rejected (case-insensitive)
    const dupAdd = await apiJson(baseUrl, "/api/admin/areas", {
      method: "POST",
      token: adminToken,
      body: { name: "hayatabad" },
    });
    assert.equal(dupAdd.status, 409);

    const dupEdit = await apiJson(baseUrl, "/api/admin/areas/2", {
      method: "PUT",
      token: adminToken,
      body: { name: "HAYATABAD" },
    });
    assert.equal(dupEdit.status, 409);

    // Admin can edit unused area (#2 Saddar -> Saddar Bazar)
    const editOk = await apiJson(baseUrl, "/api/admin/areas/2", {
      method: "PUT",
      token: adminToken,
      body: { name: "Saddar Bazar" },
    });
    assert.equal(editOk.status, 200);
    assert.equal(editOk.data.area.name, "Saddar Bazar");

    // Area referenced by Doctor #1 (#1 Hayatabad) cannot be deleted (FOR UPDATE transaction + ROLLBACK)
    const logStartInUse = state.queryLog.length;
    const delInUse = await apiJson(baseUrl, "/api/admin/areas/1", {
      method: "DELETE",
      token: adminToken,
    });
    assert.equal(delInUse.status, 409);
    assert.match(delInUse.data.message, /1 doctor is assigned to this area/i);
    assert.equal(state.doctors[0].area_id, 1);
    assert.ok(state.areas.some((a) => a.id === 1));
    const inUseQueries = state.queryLog.slice(logStartInUse);
    assert.equal(inUseQueries[0], "BEGIN");
    assert.match(inUseQueries[1], /SELECT id, name FROM areas WHERE id = \$1 FOR UPDATE/i);
    assert.match(inUseQueries[2], /SELECT COUNT\(\*\)::int AS count FROM doctors WHERE area_id = \$1/i);
    assert.equal(inUseQueries[3], "ROLLBACK");

    // Missing area returns 404 and rolls back cleanly
    const logStartMissing = state.queryLog.length;
    const delMissing = await apiJson(baseUrl, "/api/admin/areas/9999", {
      method: "DELETE",
      token: adminToken,
    });
    assert.equal(delMissing.status, 404);
    const missingQueries = state.queryLog.slice(logStartMissing);
    assert.equal(missingQueries[0], "BEGIN");
    assert.match(missingQueries[1], /SELECT id, name FROM areas WHERE id = \$1 FOR UPDATE/i);
    assert.equal(missingQueries[2], "ROLLBACK");

    // Transaction rollback works on unexpected DB error during delete
    state.injectAreaDeleteError = true;
    const logStartErr = state.queryLog.length;
    const delErr = await apiJson(baseUrl, "/api/admin/areas/2", {
      method: "DELETE",
      token: adminToken,
    });
    state.injectAreaDeleteError = false;
    assert.equal(delErr.status, 500);
    assert.ok(state.areas.some((a) => a.id === 2));
    const errQueries = state.queryLog.slice(logStartErr);
    assert.equal(errQueries[0], "BEGIN");
    assert.equal(errQueries[errQueries.length - 1], "ROLLBACK");

    // Unused area (#2 Saddar Bazar) locks FOR UPDATE, verifies count = 0, deletes, and commits
    const logStartUnused = state.queryLog.length;
    const delUnused = await apiJson(baseUrl, "/api/admin/areas/2", {
      method: "DELETE",
      token: adminToken,
    });
    assert.equal(delUnused.status, 200);
    assert.equal(state.areas.some((a) => a.id === 2), false);
    const unusedQueries = state.queryLog.slice(logStartUnused);
    assert.deepEqual(unusedQueries, [
      "BEGIN",
      "SELECT id, name FROM areas WHERE id = $1 FOR UPDATE",
      "SELECT COUNT(*)::int AS count FROM doctors WHERE area_id = $1",
      "DELETE FROM areas WHERE id = $1 RETURNING id, name",
      "COMMIT",
    ]);
  });

  // 6. Existing doctor search and appointment booking still work
  await t.test("doctor search, public areas, and appointment booking still work", async () => {
    const areasRes = await apiJson(baseUrl, "/api/public/areas");
    assert.equal(areasRes.status, 200);
    assert.equal(areasRes.data.areas.length, 1);
    assert.equal(areasRes.data.areas[0].name, "Hayatabad");

    const searchRes = await apiJson(baseUrl, "/api/doctors/search");
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.doctors.length, 1);
    assert.equal(searchRes.data.doctors[0].area, "Hayatabad");

    const bookRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: {
        doctor_id: 1,
        appointment_date: "2026-12-20",
        appointment_time: "10:00",
        reason: "Routine checkup",
        consultation_mode: "in_person",
      },
    });
    assert.equal(bookRes.status, 201);
    assert.equal(bookRes.data.success, true);
    assert.equal(String(bookRes.data.appointment.token_number), "3");
  });
});
