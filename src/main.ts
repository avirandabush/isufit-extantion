import { parseAttendancePdf } from "./pdf-parser";
import type {
  AttendanceDay,
  IsufitFillResponse,
  IsufitGridPreview,
  IsufitRequest,
  IsufitResponse,
} from "./types";
import "./style.css";

interface ExtensionTab {
  id?: number;
}

interface ExtensionTabsApi {
  create(options: { url: string }): Promise<unknown>;
  query(options: {
    url?: string;
    active?: boolean;
    lastFocusedWindow?: boolean;
  }): Promise<ExtensionTab[]>;
  sendMessage(
    tabId: number,
    message: IsufitRequest,
  ): Promise<IsufitResponse | undefined>;
}

interface ExtensionSidePanelApi {
  open(options: { tabId: number }): Promise<void>;
}

interface ExtensionApiGlobals {
  browser?: {
    tabs: ExtensionTabsApi;
    sidebarAction?: { open(): Promise<void> };
  };
  chrome?: {
    tabs: ExtensionTabsApi;
    sidePanel?: ExtensionSidePanelApi;
  };
}

const fileInput = requiredElement<HTMLInputElement>("#pdf-file");
const fileName = requiredElement<HTMLParagraphElement>("#file-name");
const status = requiredElement<HTMLParagraphElement>("#status");
const error = requiredElement<HTMLParagraphElement>("#error");
const results = requiredElement<HTMLElement>("#results");
const resultsSummary = requiredElement<HTMLParagraphElement>("#results-summary");
const tableHead = requiredElement<HTMLTableSectionElement>("#table-head");
const tableBody = requiredElement<HTMLTableSectionElement>("#table-body");
const printButton = requiredElement<HTMLButtonElement>("#print-button");
const matchButton = requiredElement<HTMLButtonElement>("#match-button");
const fillEmptyButton = requiredElement<HTMLButtonElement>("#fill-empty-button");
const fillAllButton = requiredElement<HTMLButtonElement>("#fill-all-button");
const matchStatus = requiredElement<HTMLParagraphElement>("#match-status");
const popupHelp = requiredElement<HTMLElement>("#popup-help");
const openSidePanelLink = requiredElement<HTMLAnchorElement>("#open-side-panel");

const isStandalone = new URLSearchParams(window.location.search).get("standalone") === "1";
let parsedDays: AttendanceDay[] = [];
let sitePreview: IsufitGridPreview | null = null;
popupHelp.hidden = isStandalone;

openSidePanelLink.addEventListener("click", async (event) => {
  const extensionApis = window as Window & ExtensionApiGlobals;
  const tabsApi = extensionApis.browser?.tabs ?? extensionApis.chrome?.tabs;
  const firefoxSidebar = extensionApis.browser?.sidebarAction;
  const chromeSidePanel = extensionApis.chrome?.sidePanel;
  if (!firefoxSidebar && !chromeSidePanel) return;

  event.preventDefault();

  try {
    if (firefoxSidebar) {
      await firefoxSidebar.open();
    } else {
      const activeTabs = await tabsApi?.query({
        active: true,
        lastFocusedWindow: true,
      });
      const tabId = activeTabs?.[0]?.id;
      if (tabId === undefined) {
        throw new Error("Could not identify the active tab for the side panel.");
      }
      await chromeSidePanel?.open({ tabId });
    }
  } catch (cause) {
    console.error("Could not open the importer side panel", cause);
    showError("לא ניתן לפתוח את סרגל הצד. טענו מחדש את התוסף ונסו שוב.");
  }
});

fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  if (!file) return;

  clearError();
  results.hidden = true;
  matchButton.hidden = true;
  fillEmptyButton.hidden = true;
  fillAllButton.hidden = true;
  matchStatus.hidden = true;
  sitePreview = null;
  parsedDays = [];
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
    parsedDays = days;
    matchButton.hidden = false;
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
matchButton.addEventListener("click", checkIsufitMatch);
fillEmptyButton.addEventListener("click", () => fillIsufit("empty"));
fillAllButton.addEventListener("click", () => fillIsufit("all"));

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
  addHeader(headerRow, "התאמה באיסופית", "no-print");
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

    const matchCell = document.createElement("td");
    matchCell.className = "site-match no-print";
    matchCell.textContent = describeMatch(day, sitePreview);
    row.append(matchCell);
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

async function checkIsufitMatch(): Promise<void> {
  clearError();
  matchStatus.hidden = true;
  fillEmptyButton.hidden = true;
  fillAllButton.hidden = true;
  matchButton.disabled = true;

  const extensionApis = window as Window & ExtensionApiGlobals;
  const tabsApi = extensionApis.browser?.tabs ?? extensionApis.chrome?.tabs;
  if (!tabsApi) {
    showError("בדיקת התאמה זמינה מתוך תוסף Chrome או Firefox בלבד.");
    matchButton.disabled = false;
    return;
  }

  try {
    const tabs = await tabsApi.query({
      url: "https://extisufit.ngsoft.com/isufit/*",
    });

    if (tabs.length === 0) {
      showError("לא נמצאה לשונית איסופית פתוחה בדפדפן. פתחו את מסך הנוכחות ונסו שוב.");
      return;
    }
    if (tabs.length > 1 || tabs[0].id === undefined) {
      showError("נמצאו כמה לשוניות איסופית או שלא ניתן לזהות לשונית אחת. השאירו מסך אחד פתוח ונסו שוב.");
      return;
    }

    const response = await tabsApi.sendMessage(tabs[0].id, {
      type: "isufit:preview",
      days: parsedDays.map((day) => ({
        date: day.date,
        pairCount: day.timePairs.length,
      })),
    });

    if (!response?.ok || response.action !== "preview") {
      showError("לא זוהתה טבלת הנוכחות. פתחו את מסך דיווח הנוכחות באיסופית ונסו שוב.");
      return;
    }

    sitePreview = response;
    renderResults(parsedDays);
    if (!response.monthMatch) {
      fillEmptyButton.hidden = true;
      fillAllButton.hidden = true;
      showError(describeMonthMismatch(response));
      return;
    }

    const hasFillableMatches = parsedDays.some(
      (sourceDay) =>
        sourceDay.timePairs.length > 0 &&
        response.days.some(
          (day) =>
            day.date === sourceDay.date && day.rowFound && day.availablePairs > 0,
        ),
    );
    fillEmptyButton.hidden = !hasFillableMatches;
    fillAllButton.hidden = !hasFillableMatches;
    matchButton.hidden = hasFillableMatches;
    matchStatus.textContent = describePreview(response, parsedDays.length);
    matchStatus.hidden = false;
  } catch (cause) {
    console.error("Isufit preview failed", cause);
    showError("לא התקבלה תגובה ממסך איסופית. טענו מחדש את התוסף ואת עמוד איסופית ונסו שוב.");
  } finally {
    matchButton.disabled = false;
  }
}

async function fillIsufit(mode: "empty" | "all"): Promise<void> {
  clearError();
  if (!sitePreview) {
    showError("בדקו התאמה מול איסופית לפני מילוי השדות.");
    return;
  }
  if (!sitePreview.monthMatch) {
    showError("חודש הדוח אינו תואם לחודש הפתוח באיסופית. בדקו את החודש ונסו שוב.");
    return;
  }

  fillEmptyButton.disabled = true;
  fillAllButton.disabled = true;
  fillEmptyButton.hidden = true;
  fillAllButton.hidden = true;

  const extensionApis = window as Window & ExtensionApiGlobals;
  const tabsApi = extensionApis.browser?.tabs ?? extensionApis.chrome?.tabs;
  if (!tabsApi) {
    showError("מילוי שדות זמין מתוך תוסף Chrome או Firefox בלבד.");
    fillEmptyButton.hidden = false;
    fillAllButton.hidden = false;
    enableFillButtons();
    return;
  }

  try {
    const tabs = await tabsApi.query({
      url: "https://extisufit.ngsoft.com/isufit/*",
    });

    if (tabs.length === 0) {
      sitePreview = null;
      matchButton.hidden = false;
      showError("לא נמצאה לשונית איסופית פתוחה בדפדפן. פתחו את מסך הנוכחות ונסו שוב.");
      return;
    }
    if (tabs.length > 1 || tabs[0].id === undefined) {
      sitePreview = null;
      matchButton.hidden = false;
      showError("נמצאו כמה לשוניות איסופית או שלא ניתן לזהות לשונית אחת. השאירו מסך אחד פתוח ונסו שוב.");
      return;
    }

    const tabId = tabs[0].id;
    const currentPreview = await tabsApi.sendMessage(tabId, {
      type: "isufit:preview",
      days: parsedDays.map((day) => ({
        date: day.date,
        pairCount: day.timePairs.length,
      })),
    });

    if (!currentPreview?.ok || currentPreview.action !== "preview") {
      sitePreview = null;
      matchButton.hidden = false;
      showError("לא זוהתה טבלת הנוכחות. פתחו את מסך דיווח הנוכחות ונסו שוב.");
      return;
    }

    sitePreview = currentPreview;
    renderResults(parsedDays);
    if (!currentPreview.monthMatch) {
      matchButton.hidden = false;
      showError(describeMonthMismatch(currentPreview));
      return;
    }

    const hasFillableMatches = parsedDays.some(
      (sourceDay) =>
        sourceDay.timePairs.length > 0 &&
        currentPreview.days.some(
          (day) =>
            day.date === sourceDay.date && day.rowFound && day.availablePairs > 0,
        ),
    );
    if (!hasFillableMatches) {
      matchButton.hidden = false;
      matchStatus.textContent = describePreview(currentPreview, parsedDays.length);
      matchStatus.hidden = false;
      showError("לא נמצאו תאריכים עם שדות שעות זמינים למילוי. בדקו את החודש והטבלה ונסו שוב.");
      return;
    }

    matchButton.hidden = true;
    fillEmptyButton.hidden = false;
    fillAllButton.hidden = false;
    matchStatus.textContent = describePreview(currentPreview, parsedDays.length);
    matchStatus.hidden = false;

    if (
      mode === "all" &&
      !window.confirm(
        "חודש הדוח תואם לחודש הפתוח באיסופית. מילוי הכל יחליף ערכי כניסה/יציאה קיימים בתאריכים התואמים לדוח, ויפעיל את השמירה האוטומטית של איסופית לכל שדה בנפרד. זוגות שאינם בדוח ועמודות הסיכום לא ישתנו. להמשיך?",
      )
    ) {
      return;
    }

    const response = await tabsApi.sendMessage(tabId, {
      type: "isufit:fill",
      mode,
      days: parsedDays.map((day) => ({
        date: day.date,
        timePairs: day.timePairs,
      })),
    });

    if (response?.action === "fill" && !response.ok && response.reason === "month-mismatch") {
      sitePreview = null;
      fillEmptyButton.hidden = true;
      fillAllButton.hidden = true;
      matchButton.hidden = false;
      showError(describeMonthMismatch(response));
      return;
    }
    if (response?.action === "fill" && !response.ok) {
      const acknowledgedFields = response.days.reduce(
        (total, day) => total + day.filledFields + day.overwrittenFields,
        0,
      );
      sitePreview = null;
      fillEmptyButton.hidden = true;
      fillAllButton.hidden = true;
      matchButton.hidden = false;
      if (response.reason === "save-frame-not-found") {
        showError("לא נמצא מנגנון השמירה של איסופית. לא נשלחו שינויים.");
      } else if (response.reason === "save-timeout") {
        showError(
          `איסופית הגיבה לשמירה של ${acknowledgedFields} שדות, אך לא התקבלה תגובה לשדה נוסף. עצרתי את המילוי; בדקו את הטבלה לפני ניסיון נוסף.`,
        );
      } else {
        showError(
          `המילוי נעצר עקב שגיאה. התקבלו תגובות שמירה עבור ${acknowledgedFields} שדות. בדקו את הטבלה לפני ניסיון נוסף.`,
        );
      }
      return;
    }
    if (!response?.ok || response.action !== "fill") {
      sitePreview = null;
      fillEmptyButton.hidden = true;
      fillAllButton.hidden = true;
      matchButton.hidden = false;
      showError("לא נמצאה טבלת נוכחות למילוי. בדקו שהחודש המתאים פתוח ונסו שוב.");
      return;
    }

    sitePreview = {
      action: "preview",
      ok: true,
      totalRows: response.totalRows,
      sourceMonths: response.sourceMonths,
      gridMonths: response.gridMonths,
      monthMatch: response.monthMatch,
      days: response.days.map(({ date, rowFound, availablePairs, filledPairs }) => ({
        date,
        rowFound,
        availablePairs,
        filledPairs,
      })),
    };
    renderResults(parsedDays);
    matchStatus.textContent = describeFill(response);
    matchStatus.hidden = false;
    status.textContent = "העדכונים נשלחו בזה אחר זה דרך מנגנון השמירה של איסופית.";
  } catch (cause) {
    console.error("Isufit field fill failed", cause);
    sitePreview = null;
    fillEmptyButton.hidden = true;
    fillAllButton.hidden = true;
    matchButton.hidden = false;
    showError("המילוי לא הושלם. טענו מחדש את מסך איסופית ובדקו שההרשאה לאתר פעילה.");
  } finally {
    enableFillButtons();
  }
}

function enableFillButtons(): void {
  fillEmptyButton.disabled = false;
  fillAllButton.disabled = false;
}

function describeFill(response: IsufitFillResponse): string {
  const totals = response.days.reduce(
    (result, day) => ({
      filled: result.filled + day.filledFields,
      overwritten: result.overwritten + day.overwrittenFields,
      skipped: result.skipped + day.skippedExistingFields,
      unchanged: result.unchanged + day.unchangedFields,
      unavailable: result.unavailable + day.unavailableFields,
      missingRows: result.missingRows + Number(!day.rowFound),
    }),
    {
      filled: 0,
      overwritten: 0,
      skipped: 0,
      unchanged: 0,
      unavailable: 0,
      missingRows: 0,
    },
  );
  const notes = [
    totals.overwritten ? `${totals.overwritten} ערכים הוחלפו` : "",
    totals.skipped ? `${totals.skipped} ערכים קיימים דולגו` : "",
    totals.unchanged ? `${totals.unchanged} ערכים כבר היו זהים` : "",
    totals.unavailable ? `${totals.unavailable} שדות לא זמינים` : "",
    totals.missingRows ? `${totals.missingRows} תאריכים לא נמצאו` : "",
  ].filter(Boolean);

  const acknowledgedFields = totals.filled + totals.overwritten;
  return `איסופית הגיבה לשמירה של ${acknowledgedFields} שדות כניסה/יציאה${notes.length ? ` · ${notes.join(" · ")}` : ""}. בדקו את הערכים בטבלה.`;
}

function describeMatch(day: AttendanceDay, preview: IsufitGridPreview | null): string {
  if (!preview) return "לא נבדק";

  const match = preview.days.find((candidate) => candidate.date === day.date);
  if (!match?.rowFound) return "התאריך לא מופיע במסך";
  if (day.timePairs.length === 0) return "התאריך נמצא · אין שעות בדוח";
  if (match.availablePairs < day.timePairs.length) {
    return `חסרים שדות (${match.availablePairs}/${day.timePairs.length} זוגות)`;
  }
  if (match.filledPairs > 0) {
    return `קיימים נתונים ב־${match.filledPairs} זוגות`;
  }
  return `התאריך נמצא · ${day.timePairs.length} זוגות זמינים`;
}

function describePreview(preview: IsufitGridPreview, sourceDayCount: number): string {
  const matchedCount = preview.days.filter((day) => day.rowFound).length;
  const missingCount = sourceDayCount - matchedCount;
  const filledPairs = preview.days.reduce((total, day) => total + day.filledPairs, 0);
  const missingSummary = missingCount ? ` · ${missingCount} תאריכים לא נמצאו במסך` : "";
  const filledSummary = filledPairs
    ? ` · נמצאו נתונים קיימים ב־${filledPairs} זוגות`
    : "";

  return `החודש תואם (${formatMonths(preview.sourceMonths)}) · נמצאו ${matchedCount} מתוך ${sourceDayCount} תאריכים במסך (${preview.totalRows} שורות). לא בוצעו שינויים${missingSummary}${filledSummary}.`;
}

function describeMonthMismatch(
  response: Pick<IsufitGridPreview, "sourceMonths" | "gridMonths">,
): string {
  return `חודש הדוח (${formatMonths(response.sourceMonths)}) אינו תואם לחודש באיסופית (${formatMonths(response.gridMonths)}). המילוי חסום. בחרו את החודש הנכון ולחצו שוב על בדיקת התאמה.`;
}

function formatMonths(months: string[]): string {
  return months.length
    ? months.map((month) => `${month.slice(5, 7)}/${month.slice(0, 4)}`).join(", ")
    : "לא זוהה";
}

function addHeader(row: HTMLTableRowElement, text: string, className = ""): void {
  const cell = document.createElement("th");
  cell.scope = "col";
  cell.textContent = text;
  cell.className = className;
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
