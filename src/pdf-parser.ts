import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { AttendanceDay, TimePair } from "./types";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface PositionedText {
  text: string;
  x: number;
  y: number;
}

interface TextLine {
  y: number;
  items: PositionedText[];
}

interface TextField {
  text: string;
  x: number;
  items: PositionedText[];
}

const DATE_PATTERN = /(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/;
const TIME_PATTERN = /(?:^|\D)([0-2]?\d):([0-5]\d)(?:\D|$)/;
const DECIMAL_PATTERN = /^\d{1,2}\.\d{2}$/;
const FIELD_GAP = 14;

export async function parseAttendancePdf(file: File): Promise<AttendanceDay[]> {
  const loadingTask = pdfjsLib.getDocument({ data: await file.arrayBuffer() });
  const document = await loadingTask.promise;
  const days: AttendanceDay[] = [];

  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const lines = groupIntoLines(
        content.items.flatMap((item) => {
          if (!("str" in item) || !item.str.trim()) return [];
          return [{
            text: item.str.trim(),
            x: item.transform[4],
            y: item.transform[5],
          }];
        }),
      );

      for (const line of lines) {
        const day = parseLine(line);
        if (day) days.push(day);
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  return deduplicateDays(days).sort((a, b) => a.date.localeCompare(b.date));
}

function groupIntoLines(items: PositionedText[]): TextLine[] {
  const lines: TextLine[] = [];

  for (const item of items) {
    const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
    if (line) {
      line.items.push(item);
      line.y = (line.y * (line.items.length - 1) + item.y) / line.items.length;
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }

  return lines.sort((a, b) => b.y - a.y);
}

function parseLine(line: TextLine): AttendanceDay | null {
  const fields = groupIntoFields(line.items);
  const dateField = fields.find((field) => {
    const compactText = field.text.replace(/\s/g, "");
    // The weekday marker distinguishes attendance rows from report metadata dates.
    return /^[אבגדהוש](?=\d{1,2}[./-])/.test(compactText) &&
      DATE_PATTERN.test(compactText) &&
      !TIME_PATTERN.test(compactText);
  });
  const dateMatch = dateField?.text.replace(/\s/g, "").match(DATE_PATTERN);
  if (!dateMatch || !dateField) return null;

  const day = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const rawYear = Number(dateMatch[3]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() !== month - 1 ||
    parsedDate.getUTCDate() !== day
  ) {
    return null;
  }

  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const rightToLeft = [...fields].sort((a, b) => b.x - a.x);
  const timeTokens = rightToLeft.flatMap((field) => {
    const match = field.text.replace(/\s/g, "").match(TIME_PATTERN);
    if (!match) return [];
    const hour = Number(match[1]);
    if (hour > 23) return [];
    return [{ value: `${String(hour).padStart(2, "0")}:${match[2]}`, x: field.x }];
  });
  const timePairs: TimePair[] = [];

  for (let index = 0; index + 1 < timeTokens.length && index < 6; index += 2) {
    timePairs.push({
      entry: timeTokens[index].value,
      exit: timeTokens[index + 1].value,
    });
  }

  const leftmostTimeX = timeTokens.length
    ? Math.min(...timeTokens.map((token) => token.x))
    : Number.POSITIVE_INFINITY;
  const reportedTotal = rightToLeft
    .filter(
      (field) =>
        field.x < leftmostTimeX &&
        DECIMAL_PATTERN.test(field.text.replace(/\s/g, "")),
    )
    .sort((a, b) => b.x - a.x)[0]?.text ?? null;

  const calculatedTotal = calculateTotal(timePairs);
  const totalHours = reportedTotal?.replace(/\s/g, "") ?? calculatedTotal;

  return {
    date,
    weekday: new Intl.DateTimeFormat("he-IL", {
      weekday: "short",
      timeZone: "UTC",
    }).format(parsedDate),
    timePairs,
    totalHours,
    totalSource: reportedTotal ? "pdf" : calculatedTotal ? "calculated" : null,
  };
}

function groupIntoFields(items: PositionedText[]): TextField[] {
  const sortedItems = [...items].sort((a, b) => a.x - b.x);
  const fields: TextField[] = [];

  for (const item of sortedItems) {
    const field = fields.at(-1);
    const previousItem = field?.items.at(-1);
    if (field && previousItem && item.x - previousItem.x <= FIELD_GAP) {
      field.items.push(item);
      field.text += item.text;
    } else {
      fields.push({ text: item.text, x: item.x, items: [item] });
    }
  }

  return fields;
}

function calculateTotal(pairs: TimePair[]): string | null {
  if (pairs.length === 0) return null;
  let minutes = 0;

  for (const pair of pairs) {
    const [entryHour, entryMinute] = pair.entry.split(":").map(Number);
    const [exitHour, exitMinute] = pair.exit.split(":").map(Number);
    let duration = exitHour * 60 + exitMinute - (entryHour * 60 + entryMinute);
    if (duration < 0) duration += 24 * 60;
    minutes += duration;
  }

  return (minutes / 60).toFixed(2);
}

function deduplicateDays(days: AttendanceDay[]): AttendanceDay[] {
  const byDate = new Map<string, AttendanceDay>();
  for (const day of days) byDate.set(day.date, day);
  return [...byDate.values()];
}
