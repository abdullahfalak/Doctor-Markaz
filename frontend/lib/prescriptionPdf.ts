import { formatDate } from "./api";
import { formatPktDateTime, type PrescriptionVersion } from "./clinicalApi";

type PdfLineSpec = {
  text: string;
  font: "F1" | "F2";
  size: number;
  x?: number;
  gapBefore?: number;
  gapAfter?: number;
};

const A4_WIDTH = 595;
const A4_HEIGHT = 842;
const MARGIN_LEFT = 44;
const MARGIN_RIGHT = 44;
const TOP_Y = 796;
const BOTTOM_Y = 54;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_LEFT - MARGIN_RIGHT;

/**
 * Normalize Unicode punctuation into clean PDF WinAnsi ASCII so embedded
 * Helvetica streams remain readable without font subset dependencies.
 */
function sanitizePdfText(raw: unknown): string {
  const input = String(raw ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u2022\u25cf]/g, "*")
    .replace(/[\u2014\u2013]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u211e/g, "Rx")
    .replace(/\u00b0/g, " deg ")
    .replace(/\s+/g, " ")
    .trim();

  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      out += input[i];
    } else {
      out += " ";
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapTextToLines(raw: string, fontSize: number, maxWidth: number): string[] {
  const cleanParagraphs = String(raw || "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const approxCharWidth = fontSize * 0.52;
  const maxChars = Math.max(20, Math.floor(maxWidth / approxCharWidth));
  const result: string[] = [];

  for (const para of cleanParagraphs) {
    const text = sanitizePdfText(para);
    if (!text) {
      result.push("");
      continue;
    }

    const words = text.split(" ");
    let current = "";
    for (const word of words) {
      if (word.length > maxChars) {
        if (current) {
          result.push(current);
          current = "";
        }
        for (let idx = 0; idx < word.length; idx += maxChars) {
          result.push(word.slice(idx, idx + maxChars));
        }
        continue;
      }
      const next = current ? `${current} ${word}` : word;
      if (next.length <= maxChars) {
        current = next;
      } else {
        if (current) result.push(current);
        current = word;
      }
    }
    if (current) {
      result.push(current);
    }
  }

  return result;
}

function pushWrapped(
  lines: PdfLineSpec[],
  text: string,
  {
    font = "F1",
    size = 10,
    x = MARGIN_LEFT,
    gapBefore = 0,
    gapAfter = 0,
  }: Partial<PdfLineSpec> = {}
) {
  const wrapped = wrapTextToLines(text, size, CONTENT_WIDTH - (x - MARGIN_LEFT));
  wrapped.forEach((segment, idx) => {
    lines.push({
      text: segment,
      font,
      size,
      x,
      gapBefore: idx === 0 ? gapBefore : 0,
      gapAfter: idx === wrapped.length - 1 ? gapAfter : 0,
    });
  });
}

function buildPrescriptionLines(version: PrescriptionVersion): PdfLineSpec[] {
  const lines: PdfLineSpec[] = [];
  const doc = version.doctor_snapshot;
  const pat = version.patient_snapshot;

  lines.push({
    text: "DOCTOR MARKAZ - PESHAWAR DIGITAL PRESCRIPTION",
    font: "F2",
    size: 13,
    gapAfter: 4,
  });

  if (version.status === "voided") {
    pushWrapped(
      lines,
      "NOTICE: VOIDED PRESCRIPTION - Preserved for medical audit history only.",
      { font: "F2", size: 10, gapAfter: 4 }
    );
  }

  pushWrapped(lines, sanitizePdfText(doc?.doctor_name || "Doctor"), {
    font: "F2",
    size: 14,
    gapBefore: 2,
  });
  if (doc?.doctor_qualification) {
    pushWrapped(lines, `Qualification: ${doc.doctor_qualification}`, {
      font: "F1",
      size: 10,
    });
  }
  if (doc?.doctor_pmdc) {
    pushWrapped(lines, `PMDC Reg. No: ${doc.doctor_pmdc}`, {
      font: "F2",
      size: 10,
    });
  }
  if (doc?.clinic_name) {
    pushWrapped(lines, `Clinic: ${doc.clinic_name}`, { font: "F1", size: 10 });
  }
  if (doc?.clinic_address) {
    pushWrapped(lines, `Address: ${doc.clinic_address}`, { font: "F1", size: 9 });
  }

  pushWrapped(
    lines,
    `Rx #${version.prescription_id} | Version #${version.version_number} (${String(version.status || "").toUpperCase()}) | Recorded: ${formatPktDateTime(version.created_at)}`,
    { font: "F1", size: 9, gapBefore: 4, gapAfter: 6 }
  );

  pushWrapped(
    lines,
    "------------------------------------------------------------------------------------",
    { font: "F1", size: 9, gapAfter: 4 }
  );

  const ageText =
    pat?.patient_age_years !== null && pat?.patient_age_years !== undefined
      ? `${pat.patient_age_years} years`
      : "N/A";
  const genderText = pat?.patient_gender ? pat.patient_gender : "N/A";
  pushWrapped(
    lines,
    `Patient: ${pat?.patient_name || "Patient"} | Age: ${ageText} | Gender: ${genderText}`,
    { font: "F2", size: 10, gapAfter: 6 }
  );

  if (version.chief_complaint) {
    pushWrapped(lines, `Chief Complaint: ${version.chief_complaint}`, {
      font: "F1",
      size: 10,
      gapAfter: 2,
    });
  }
  if (version.diagnosis) {
    pushWrapped(lines, `Diagnosis: ${version.diagnosis}`, {
      font: "F2",
      size: 10,
      gapAfter: 2,
    });
  }

  const vitalEntries = Object.entries(version.vitals_json || {}).filter(
    ([, v]) => v !== null && v !== undefined && String(v).trim() !== ""
  );
  if (vitalEntries.length > 0) {
    pushWrapped(
      lines,
      `Vitals: ${vitalEntries.map(([k, v]) => `${k}: ${v}`).join(", ")}`,
      { font: "F1", size: 9, gapAfter: 4 }
    );
  }

  if (version.clinical_notes) {
    pushWrapped(lines, `Clinical Notes: ${version.clinical_notes}`, {
      font: "F1",
      size: 10,
      gapAfter: 4,
    });
  }
  if (version.amendment_reason) {
    pushWrapped(lines, `Amendment Reason: ${version.amendment_reason}`, {
      font: "F1",
      size: 9,
      gapAfter: 4,
    });
  }

  pushWrapped(lines, "Rx PRESCRIBED MEDICINES", {
    font: "F2",
    size: 11,
    gapBefore: 6,
    gapAfter: 4,
  });

  const medItems = Array.isArray(version.items) ? version.items : [];
  if (medItems.length === 0) {
    pushWrapped(lines, "No medicine items recorded.", { font: "F1", size: 10 });
  } else {
    medItems.forEach((item, idx) => {
      const strengthPart = item.strength ? ` (${item.strength})` : "";
      const routePart = item.route ? ` [Route: ${item.route}]` : "";
      pushWrapped(
        lines,
        `${idx + 1}. ${item.medicine_name}${strengthPart}${routePart} - ${item.dosage}`,
        { font: "F2", size: 10, gapBefore: idx === 0 ? 0 : 4 }
      );
      pushWrapped(
        lines,
        `Frequency: ${item.frequency} | Duration: ${item.duration}`,
        { font: "F1", size: 9, x: MARGIN_LEFT + 14 }
      );
      const instr = [item.timing_instruction, item.notes].filter(Boolean).join(" - ");
      if (instr) {
        pushWrapped(lines, `Instructions: ${instr}`, {
          font: "F1",
          size: 9,
          x: MARGIN_LEFT + 14,
        });
      }
    });
  }

  const prescribedTests = Array.isArray(version.prescribed_tests)
    ? version.prescribed_tests
    : [];
  if (prescribedTests.length > 0) {
    pushWrapped(lines, `PRESCRIBED LABORATORY TESTS (${prescribedTests.length})`, {
      font: "F2",
      size: 11,
      gapBefore: 8,
      gapAfter: 4,
    });
    prescribedTests.forEach((testEntry, idx) => {
      const testName =
        typeof testEntry === "string" ? testEntry : testEntry?.test_name || "Laboratory Test";
      const samplePart =
        typeof testEntry === "object" && testEntry?.sample_type
          ? ` (${testEntry.sample_type})`
          : "";
      const notesPart =
        typeof testEntry === "object" && testEntry?.notes ? ` - ${testEntry.notes}` : "";
      pushWrapped(lines, `${idx + 1}. ${testName}${samplePart}${notesPart}`, {
        font: "F1",
        size: 9,
        x: MARGIN_LEFT + 10,
      });
    });
  }

  if (version.general_instructions) {
    pushWrapped(lines, `General Advice & Instructions: ${version.general_instructions}`, {
      font: "F1",
      size: 10,
      gapBefore: 8,
      gapAfter: 4,
    });
  }

  const followUpLabel = version.follow_up_date
    ? `${formatDate(version.follow_up_date)} (PKT)`
    : "As needed";
  pushWrapped(lines, `Follow-up Recommendation: ${followUpLabel}`, {
    font: "F2",
    size: 10,
    gapBefore: 6,
    gapAfter: 8,
  });

  pushWrapped(
    lines,
    `Digitally issued by ${doc?.doctor_name || "Doctor"} via Doctor Markaz`,
    { font: "F1", size: 9, gapBefore: 4 }
  );

  return lines;
}

/**
 * Generate a standards-compliant A4 PDF-1.4 document for a prescription version
 * without inventing any doctor credentials, PMDC numbers, or signatures.
 */
export function buildPrescriptionPdfBytes(version: PrescriptionVersion): Uint8Array {
  const lines = buildPrescriptionLines(version);
  const pageStreams: string[] = [];
  let currentCommands: string[] = [];
  let y = TOP_Y;

  const flushPage = () => {
    if (currentCommands.length > 0) {
      pageStreams.push(currentCommands.join("\n"));
      currentCommands = [];
    }
    y = TOP_Y;
  };

  for (const line of lines) {
    y -= line.gapBefore || 0;
    const lineHeight = line.size + 4;
    if (y - lineHeight < BOTTOM_Y) {
      flushPage();
    }
    const safe = escapePdfLiteral(line.text);
    const x = line.x ?? MARGIN_LEFT;
    currentCommands.push(
      `BT /${line.font} ${line.size} Tf 1 0 0 1 ${x} ${y} Tm (${safe}) Tj ET`
    );
    y -= lineHeight + (line.gapAfter || 0);
  }
  flushPage();

  if (pageStreams.length === 0) {
    pageStreams.push("BT /F1 10 Tf 1 0 0 1 44 796 Tm (Empty Prescription) Tj ET");
  }

  // Object layout:
  // 1: Catalog, 2: Pages, 3: Helvetica (/F1), 4: Helvetica-Bold (/F2),
  // then for each page i: (5 + 2*i) = Page, (6 + 2*i) = Content stream
  const objects: string[] = [];
  const pageObjNumbers: number[] = [];
  for (let i = 0; i < pageStreams.length; i += 1) {
    pageObjNumbers.push(5 + i * 2);
  }

  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNumbers.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNumbers.length} >>\nendobj\n`
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n"
  );
  objects.push(
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n"
  );

  for (let i = 0; i < pageStreams.length; i += 1) {
    const pageNum = 5 + i * 2;
    const contentNum = 6 + i * 2;
    const streamData = pageStreams[i];
    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${streamData.length} >>\nstream\n${streamData}\nendstream\nendobj\n`
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i += 1) {
    bytes[i] = pdf.charCodeAt(i) & 0xff;
  }
  return bytes;
}

export function getPrescriptionPdfFilename(version: PrescriptionVersion): string {
  const rxId = Number(version.prescription_id) || 0;
  const verNum = Number(version.version_number) || 1;
  return `Doctor-Markaz-Rx-${rxId}-v${verNum}.pdf`;
}

export function downloadPrescriptionPdf(version: PrescriptionVersion): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const bytes = buildPrescriptionPdfBytes(version);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/pdf" });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = getPrescriptionPdfFilename(version);
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  }
  return true;
}
