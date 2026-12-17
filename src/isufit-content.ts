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

const SAVE_FRAME_TIMEOUT_MS = 15_000;

const extensionApis = window as Window & ContentScriptGlobals;
const runtime = extensionApis.browser?.runtime ?? extensionApis.chrome?.runtime;

if (!runtime) {
  console.error("Isufit attendance content script has no extension runtime.");
} else {
  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isExtensionRequest(message)) return false;

    const grid = findAttendanceGrid();
    if (!grid) return false;

    if (message.type === "isufit:preview") {
      sendResponse(inspectAttendanceGrid(message, grid));
      return false;
    }

    void fillAttendanceGrid(message, grid)
      .then(sendResponse)
      .catch((cause: unknown) => {
        console.error("Isufit fill failed unexpectedly", cause);
        sendResponse({
          action: "fill",
          ok: false,
          reason: "save-error",
          totalRows: grid.totalRows,
          sourceMonths: getMonths(message.days.map((day) => day.date)),
          gridMonths: grid.months,
          monthMatch: false,
          pendingFields: 0,
          days: [],
        });
      });
    return true;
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

function inspectAttendanceGrid(
  request: IsufitPreviewRequest,
  grid: AttendanceGrid,
): IsufitGridPreview {
  const sourceMonths = getMonths(request.days.map((day) => day.date));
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

async function fillAttendanceGrid(
  request: IsufitFillRequest,
  grid: AttendanceGrid,
): Promise<IsufitFillResponse> {
  const sourceMonths = getMonths(request.days.map((day) => day.date));
  if (!areMonthsEqual(sourceMonths, grid.months)) {
    return {
      action: "fill",
      ok: false,
      reason: "month-mismatch",
      totalRows: grid.totalRows,
      sourceMonths,
      gridMonths: grid.months,
      monthMatch: false,
      pendingFields: 0,
      days: [],
    };
  }

  const saveFrame = document.querySelector<HTMLIFrameElement>('iframe[name="opFrame"]');
  if (!saveFrame) {
    return {
      action: "fill",
      ok: false,
      reason: "save-frame-not-found",
      totalRows: grid.totalRows,
      sourceMonths,
      gridMonths: grid.months,
      monthMatch: true,
      pendingFields: 0,
      days: [],
    };
  }

  const days: IsufitFillResponse["days"] = [];
  for (const sourceDay of request.days) {
    const row = grid.rowsByDate.get(sourceDay.date);
    if (!row) {
      days.push({
        date: sourceDay.date,
        rowFound: false,
        availablePairs: 0,
        filledPairs: 0,
        filledFields: 0,
        overwrittenFields: 0,
        skippedExistingFields: 0,
        unchangedFields: 0,
        unavailableFields: sourceDay.timePairs.length * 2,
      });
      continue;
    }

    const pairs = getEditablePairs(row, grid.pairColumns);
    const dayResult = {
      date: sourceDay.date,
      rowFound: true,
      availablePairs: pairs.filter((pair) => pair.entry !== null && pair.exit !== null).length,
      filledPairs: 0,
      filledFields: 0,
      overwrittenFields: 0,
      skippedExistingFields: 0,
      unchangedFields: 0,
      unavailableFields: 0,
    };

    for (let index = 0; index < sourceDay.timePairs.length; index += 1) {
      const sourcePair = sourceDay.timePairs[index];
      const targetPair = pairs[index];
      if (!targetPair) {
        dayResult.unavailableFields += 2;
        continue;
      }

      for (const [field, value] of [
        [targetPair.entry, sourcePair.entry],
        [targetPair.exit, sourcePair.exit],
      ] as const) {
        if (!field) {
          dayResult.unavailableFields += 1;
          continue;
        }

        const currentValue = field.value.trim();
        if (request.mode === "empty" && currentValue !== "") {
          dayResult.skippedExistingFields += 1;
          continue;
        }
        if (currentValue === value) {
          dayResult.unchangedFields += 1;
          continue;
        }

        try {
          await setFieldValue(field, value, saveFrame);
        } catch (cause) {
          console.error("Isufit did not complete a field save", cause);
          days.push(dayResult);
          return {
            action: "fill",
            ok: false,
            reason: "save-timeout",
            totalRows: grid.totalRows,
            sourceMonths,
            gridMonths: grid.months,
            monthMatch: true,
            pendingFields: 1,
            days,
          };
        }

        if (currentValue === "") dayResult.filledFields += 1;
        else dayResult.overwrittenFields += 1;
      }
    }

    dayResult.filledPairs = pairs.filter(
      (pair) =>
        pair.entry !== null &&
        pair.exit !== null &&
        (pair.entry.value.trim() !== "" || pair.exit.value.trim() !== ""),
    ).length;
    days.push(dayResult);
  }

  return {
    action: "fill",
    ok: true,
    totalRows: grid.totalRows,
    sourceMonths,
    gridMonths: grid.months,
    monthMatch: true,
    pendingFields: 0,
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

async function setFieldValue(
  field: EditableField,
  value: string,
  saveFrame: HTMLIFrameElement,
): Promise<void> {
  if (!saveFrame.isConnected) throw new Error("The Isufit save frame was removed.");
  if (saveFrame.contentDocument?.readyState === "loading") {
    await waitForSaveFrameLoad(saveFrame);
  }

  const saveCompleted = waitForSaveFrameLoad(saveFrame);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
  await saveCompleted;
}

function waitForSaveFrameLoad(saveFrame: HTMLIFrameElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const onLoad = (): void => {
      window.clearTimeout(timeoutId);
      resolve();
    };
    const timeoutId = window.setTimeout(() => {
      saveFrame.removeEventListener("load", onLoad);
      reject(new Error("Timed out waiting for Isufit's automatic save response."));
    }, SAVE_FRAME_TIMEOUT_MS);
    saveFrame.addEventListener("load", onLoad, { once: true });
  });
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
