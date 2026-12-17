import { parseAttendancePdf } from "./pdf-parser";
import type { AttendanceDay } from "./types";
import "./style.css";

const fileInput = requiredElement<HTMLInputElement>("#pdf-file");
const fileName = requiredElement<HTMLParagraphElement>("#file-name");
const status = requiredElement<HTMLParagraphElement>("#status");
const error = requiredElement<HTMLParagraphElement>("#error");
const results = requiredElement<HTMLElement>("#results");
const resultsSummary = requiredElement<HTMLParagraphElement>("#results-summary");
const tableHead = requiredElement<HTMLTableSectionElement>("#table-head");
const tableBody = requiredElement<HTMLTableSectionElement>("#table-body");
const printButton = requiredElement<HTMLButtonElement>("#print-button");

fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;

  clearError();
  results.hidden = true;
  fileName.textContent = file.name;

  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    showError("יש לבחור קובץ PDF.");
    return;
  }

  status.textContent = "מחלץ נתונים מהקובץ…";
  fileInput.disabled = true;

  try {
    const days = await parseAttendancePdf(file);
    if (days.length === 0) {
      showError("לא זוהו שורות עם תאריכים. ייתכן שה־PDF הוא סריקה או שמבנה הדוח שונה.");
      status.textContent = "החילוץ הסתיים ללא שורות מזוהות.";
      return;
    }

    renderResults(days);
    status.textContent = "החילוץ הסתיים. בדקו את הנתונים מול הדוח המקורי.";
  } catch (cause) {
    console.error("PDF parsing failed", cause);
    showError("לא ניתן לקרוא את הקובץ. בדקו שהוא PDF תקין ונסו שוב.");
    status.textContent = "החילוץ נכשל.";
  } finally {
    fileInput.disabled = false;
  }
});

printButton.addEventListener("click", () => window.print());

function renderResults(days: AttendanceDay[]): void {
  const maxPairs = Math.min(3, Math.max(1, ...days.map((day) => day.timePairs.length)));
  tableHead.replaceChildren();
  tableBody.replaceChildren();

  const headerRow = document.createElement("tr");
  addHeader(headerRow, "תאריך");
  addHeader(headerRow, "יום");
  for (let index = 0; index < maxPairs; index += 1) {
    addHeader(headerRow, `כניסה ${index + 1}`);
    addHeader(headerRow, `יציאה ${index + 1}`);
  }
  addHeader(headerRow, "סה״כ שעות");
  tableHead.append(headerRow);

  for (const day of days) {
    const row = document.createElement("tr");
    addCell(row, formatDate(day.date));
    addCell(row, day.weekday);

    for (let index = 0; index < maxPairs; index += 1) {
      const pair = day.timePairs[index];
      addCell(row, pair?.entry ?? "—");
      addCell(row, pair?.exit ?? "—");
    }

    const totalCell = document.createElement("td");
    totalCell.textContent = day.totalHours ?? "—";
    if (day.totalSource === "calculated") {
      totalCell.title = "חושב מזוגות הכניסה והיציאה";
      totalCell.className = "calculated";
    }
    row.append(totalCell);
    tableBody.append(row);
  }

  const reportedTotals = days.filter((day) => day.totalSource === "pdf").length;
  const calculatedTotals = days.filter((day) => day.totalSource === "calculated").length;
  const missingTotals = days.length - reportedTotals - calculatedTotals;
  const totalParts = [
    reportedTotals ? `${reportedTotals} מהדוח` : "",
    calculatedTotals ? `${calculatedTotals} מחושבים` : "",
    missingTotals ? `${missingTotals} ללא סך מזוהה` : "",
  ].filter(Boolean);

  resultsSummary.textContent =
    `${days.length} תאריכים זוהו · סך שעות: ${totalParts.join(", ") || "לא זוהה"}`;
  results.hidden = false;
}

function addHeader(row: HTMLTableRowElement, text: string): void {
  const cell = document.createElement("th");
  cell.scope = "col";
  cell.textContent = text;
  row.append(cell);
}

function addCell(row: HTMLTableRowElement, text: string): void {
  const cell = document.createElement("td");
  cell.textContent = text;
  row.append(cell);
}

function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}/${month}/${year}`;
}

function showError(message: string): void {
  error.textContent = message;
  error.hidden = false;
}

function clearError(): void {
  error.textContent = "";
  error.hidden = true;
}

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required UI element: ${selector}`);
  return element;
}
