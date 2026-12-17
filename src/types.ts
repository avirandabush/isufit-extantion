export interface TimePair {
  entry: string;
  exit: string;
}

export interface AttendanceDay {
  date: string;
  weekday: string;
  timePairs: TimePair[];
  totalHours: string | null;
  totalSource: "pdf" | "calculated" | null;
}

export interface IsufitPreviewRequest {
  type: "isufit:preview";
  days: Array<{
    date: string;
    pairCount: number;
  }>;
}

export interface IsufitFillRequest {
  type: "isufit:fill";
  mode: "empty" | "all";
  days: Array<{
    date: string;
    timePairs: TimePair[];
  }>;
}

export type IsufitRequest = IsufitPreviewRequest | IsufitFillRequest;

export interface IsufitDayMatch {
  date: string;
  rowFound: boolean;
  availablePairs: number;
  filledPairs: number;
}

export interface IsufitGridPreview {
  action: "preview";
  ok: boolean;
  reason?: "grid-not-found";
  totalRows: number;
  sourceMonths: string[];
  gridMonths: string[];
  monthMatch: boolean;
  days: IsufitDayMatch[];
}

export interface IsufitDayFillResult extends IsufitDayMatch {
  filledFields: number;
  overwrittenFields: number;
  skippedExistingFields: number;
  unchangedFields: number;
  unavailableFields: number;
}

export interface IsufitFillResponse {
  action: "fill";
  ok: boolean;
  reason?: "grid-not-found" | "month-mismatch" | "save-frame-not-found" | "save-timeout" | "save-error";
  totalRows: number;
  sourceMonths: string[];
  gridMonths: string[];
  monthMatch: boolean;
  pendingFields: number;
  days: IsufitDayFillResult[];
}

export type IsufitResponse = IsufitGridPreview | IsufitFillResponse;
