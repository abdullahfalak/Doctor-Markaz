/**
 * Pakistani mobile phone normalization & legacy format lookup utilities.
 */

function stripPhoneSeparators(rawPhone) {
  if (typeof rawPhone !== "string") return "";
  return rawPhone.trim().replace(/[\s()-]+/g, "");
}

/**
 * Build candidate lookup strings so users stored in canonical 03XXXXXXXXX
 * or legacy formats can sign in without rewriting database records.
 */
function getPhoneLookupCandidates(rawPhone) {
  if (typeof rawPhone !== "string") return [];
  const trimmed = rawPhone.trim();
  if (!trimmed) return [];

  const compact = stripPhoneSeparators(trimmed);
  const candidates = new Set([trimmed]);
  if (compact) {
    candidates.add(compact);
  }

  const pkMatch = /^(?:0092|\+92|92|0)(3\d{9})$/.exec(compact);
  if (pkMatch) {
    const subscriber = pkMatch[1];
    candidates.add(`0${subscriber}`);
    candidates.add(`+92${subscriber}`);
    candidates.add(`92${subscriber}`);
    candidates.add(`0092${subscriber}`);
  }

  return Array.from(candidates);
}

/**
 * Validate and normalize Pakistani mobile numbers to canonical 03XXXXXXXXX format.
 * Accepts 03XXXXXXXXX, +923XXXXXXXXX, 923XXXXXXXXX, and 00923XXXXXXXXX
 * with optional spaces, dashes, or parentheses.
 */
function normalizePakistaniPhone(rawPhone) {
  if (typeof rawPhone !== "string" || rawPhone.trim().length === 0) {
    return {
      ok: false,
      message: "Phone number is required.",
    };
  }

  const compact = stripPhoneSeparators(rawPhone);
  const pkMatch = /^(?:0092|\+92|92|0)(3\d{9})$/.exec(compact);

  if (!pkMatch) {
    return {
      ok: false,
      message:
        "Please enter a valid Pakistani mobile number (e.g. 03001234567 or +923001234567).",
    };
  }

  return {
    ok: true,
    phone: `0${pkMatch[1]}`,
  };
}

/**
 * Normalize Pakistani mobile number to +923XXXXXXXXX format for guest OTP flows.
 */
function normalizePakistanPhone(input) {
  if (typeof input !== "string") {
    return null;
  }

  let phone = input.replace(/[\s()-]/g, "");

  if (/^03\d{9}$/.test(phone)) {
    phone = "+92" + phone.slice(1);
  } else if (/^923\d{9}$/.test(phone)) {
    phone = "+" + phone;
  }

  if (!/^\+923\d{9}$/.test(phone)) {
    return null;
  }

  return phone;
}

module.exports = {
  stripPhoneSeparators,
  getPhoneLookupCandidates,
  normalizePakistaniPhone,
  normalizePakistanPhone,
};
