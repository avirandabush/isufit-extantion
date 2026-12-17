import type {
  IsufitFillRequest,
  IsufitFillResponse,
  IsufitGridPreview,
  IsufitPreviewRequest,
  IsufitRequest,
  IsufitResponse,
} from "./types";

type EditableField = HTMLInputElement | HTMLTextAreaElement;

interface RuntimeApi {
  onMessage: {
    addListener(
      listener: (
        message: unknown,
        sender: unknown,
        sendResponse: (response: IsufitResponse) => void,
      ) => boolean | void,
    ): void;
  };
}

interface ContentScriptGlobals {
  browser?: { runtime: RuntimeApi };
  chrome?: { runtime: RuntimeApi };
}

interface TimePairColumns {
  entry: number;
  exit: number;
}

interface EditablePair {
  entry: EditableField | null;
  exit: EditableField | null;
}

interface AttendanceGrid {
  totalRows: number;
  pairColumns: TimePairColumns[];
  rowsByDate: Map<string, HTMLTableRowElement>;
  months: string[];
}

const extensionApis = window as Window & ContentScriptGlobals;
const runtime = extensionApis.browser?.runtime ?? extensionApis.chrome?.runtime;

if (!runtime) {
  console.error("Isufit attendance content script has no extension runtime.");
} else {
  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isExtensionRequest(message)) return false;

    const response =
      message.type === "isufit:preview"
        ? inspectAttendanceGrid(message)
        : fillAttendanceGrid(message);
    if (!response.ok && response.reason === "grid-not-found") return false;
    sendResponse(response);
    return false;
  });
}

function isExtensionRequest(message: unknown): message is IsufitRequest {
  if (typeof message !== "object" || message === null) return false;
  const candidate = message as {
    type?: unknown;
    mode?: unknown;
    days?: unknown;
  };
  if (!Array.isArray(candidate.days)) return false;
  if (candidate.type === "isufit:preview") return true;
  return (
    candidate.type === "isufit:fill" &&
    (candidate.mode === "empty" || candidate.mode === "all")
  );
}

function inspectAttendanceGrid(request: IsufitPreviewRequest): IsufitGridPreview {
  const sourceMonths = getMonths(request.days.map((day) => day.date));
  const grid = findAttendanceGrid();
  if (!grid) {
    return {
      action: "preview",
      ok: false,
      reason: "grid-not-found",
      totalRows: 0,
      sourceMonths,
      gridMonths: [],
      monthMatch: false,
      days: [],
    };
  }

  const monthMatch = areMonthsEqual(sourceMonths, grid.months);
  return {
    action: "preview",
    ok: true,
    totalRows: grid.totalRows,
    sourceMonths,
    gridMonths: grid.months,
    monthMatch,
    days: request.days.map((sourceDay) => {
      const row = grid.rowsByDate.get(sourceDay.date);
      const pairs = row ? getEditablePairs(row, grid.pairColumns) : [];
      return {
        date: sourceDay.date,
        rowFound: row !== undefined,
        availablePairs: pairs.filter((pair) => pair.entry !== null && pair.exit !== null).length,
        filledPairs: pairs.filter(
          (pair) =>
            pair.entry !== null &&
            pair.exit !== null &&
            (pair.entry.value.trim() !== "" || pair.exit.value.trim() !== ""),
        ).length,
      };
    }),
  };
}

function fillAttendanceGrid(request: IsufitFillRequest): IsufitFillResponse {
  const sourceMonths = getMonths(request.days.map((day) => day.date));
  const grid = findAttendanceGrid();
  if (!grid) {
    return {
      action: "fill",
      ok: false,
      reason: "grid-not-found",
      totalRows: 0,
      sourceMonths,
      gridMonths: [],
      monthMatch: false,
      days: [],
    };
  }

  if (!areMonthsEqual(sourceMonths, grid.months)) {
    return {
      action: "fill",
      ok: false,
      reason: "month-mismatch",
      totalRows: grid.totalRows,
      sourceMonths,
      gridMonths: grid.months,
      monthMatch: false,
      days: [],
    };
  }

  const days = request.days.map((sourceDay) => {
    const row = grid.rowsByDate.get(sourceDay.date);
    if (!row) {
      return {
        date: sourceDay.date,
        rowFound: false,
        availablePairs: 0,
        filledPairs: 0,
        filledFields: 0,
        overwrittenFields: 0,
        skippedExistingFields: 0,
        unchangedFields: 0,
        unavailableFields: sourceDay.timePairs.length * 2,
      };
    }

    const pairs = getEditablePairs(row, grid.pairColumns);
    let filledFields = 0;
    let overwrittenFields = 0;
    let skippedExistingFields = 0;
    let unchangedFields = 0;
    let unavailableFields = 0;

    for (let index = 0; index < sourceDay.timePairs.length; index += 1) {
      const sourcePair = sourceDay.timePairs[index];
      const targetPair = pairs[index];
      if (!targetPair) {
        unavailableFields += 2;
        continue;
      }

      for (const [field, value] of [
        [targetPair.entry, sourcePair.entry],
        [targetPair.exit, sourcePair.exit],
      ] as const) {
        if (!field) {
          unavailableFields += 1;
          continue;
        }

        const currentValue = field.value.trim();
        if (request.mode === "empty" && currentValue !== "") {
          skippedExistingFields += 1;
          continue;
        }
        if (currentValue === value) {
          unchangedFields += 1;
          continue;
        }

        if (currentValue === "") {
          filledFields += 1;
        } else {
          overwrittenFields += 1;
        }
        setFieldValue(field, value);
      }
    }

    return {
      date: sourceDay.date,
      rowFound: true,
      availablePairs: pairs.filter((pair) => pair.entry !== null && pair.exit !== null).length,
      filledPairs: pairs.filter(
        (pair) =>
          pair.entry !== null &&
          pair.exit !== null &&
          (pair.entry.value.trim() !== "" || pair.exit.value.trim() !== ""),
      ).length,
      filledFields,
      overwrittenFields,
      skippedExistingFields,
      unchangedFields,
      unavailableFields,
    };
  });

  return {
    action: "fill",
    ok: true,
    totalRows: grid.totalRows,
    sourceMonths,
    gridMonths: grid.months,
    monthMatch: true,
    days,
  };
}

function findAttendanceGrid(): AttendanceGrid | null {
  for (const table of Array.from(document.querySelectorAll("table"))) {
    const rows = Array.from(table.rows);

    for (const headerRow of rows) {
      const headers = Array.from(headerRow.cells);
      const headerTexts = headers.map((cell) => normalizeText(cell.textContent ?? ""));
      const dateColumn = headerTexts.findIndex((text) => text.includes("תאריך"));
      const pairColumns = findTimePairColumns(headerTexts);
      if (dateColumn < 0 || pairColumns.length === 0) continue;

      const rowsByDate = new Map<string, HTMLTableRowElement>();
      for (const row of rows) {
        if (row === headerRow) continue;
        const cells = Array.from(row.cells);
        const date = cells[dateColumn]
          ? parseIsraeliDate(cells[dateColumn].textContent ?? "")
          : null;
        if (date) rowsByDate.set(date, row);
      }

      if (rowsByDate.size > 0) {
        return {
          totalRows: rowsByDate.size,
          pairColumns,
          rowsByDate,
          months: getMonths(Array.from(rowsByDate.keys())),
        };
      }
    }
  }

  return null;
}

function findTimePairColumns(headers: string[]): TimePairColumns[] {
  const pairs: TimePairColumns[] = [];
  let pendingEntry: number | null = null;

  for (let index = 0; index < headers.length; index += 1) {
    if (headers[index].includes("כניסה")) {
      pendingEntry = index;
    } else if (headers[index].includes("יציאה") && pendingEntry !== null) {
      pairs.push({ entry: pendingEntry, exit: index });
      pendingEntry = null;
    }
  }

  return pairs.slice(0, 3);
}

function getEditablePairs(
  row: HTMLTableRowElement,
  columns: TimePairColumns[],
): EditablePair[] {
  const cells = Array.from(row.cells);
  return columns.map(({ entry, exit }) => ({
    entry: cells[entry] ? findEditableField(cells[entry]) : null,
    exit: cells[exit] ? findEditableField(cells[exit]) : null,
  }));
}

function findEditableField(cell: HTMLTableCellElement): EditableField | null {
  const fields = Array.from(
    cell.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
  );
  return (
    fields.find((field) => {
      if (field.disabled || field.readOnly || field.getAttribute("aria-readonly") === "true") {
        return false;
      }
      if (
        field instanceof HTMLInputElement &&
        ["hidden", "button", "submit", "reset", "checkbox", "radio", "file"].includes(field.type)
      ) {
        return false;
      }
      return true;
    }) ?? null
  );
}

function setFieldValue(field: EditableField, value: string): void {
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

function parseIsraeliDate(value: string): string | null {
  const match = normalizeText(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function getMonths(dates: string[]): string[] {
  return Array.from(
    new Set(dates.map((date) => date.slice(0, 7)).filter((month) => /^\d{4}-\d{2}$/.test(month))),
  ).sort();
}

function areMonthsEqual(sourceMonths: string[], gridMonths: string[]): boolean {
  return (
    sourceMonths.length > 0 &&
    sourceMonths.length === gridMonths.length &&
    sourceMonths.every((month, index) => month === gridMonths[index])
  );
}

function normalizeText(value: string): string {
  return value.replace(/[\u200e\u200f\u202a-\u202e]/g, "").replace(/\s+/g, " ").trim();
}
