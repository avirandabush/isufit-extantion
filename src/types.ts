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
