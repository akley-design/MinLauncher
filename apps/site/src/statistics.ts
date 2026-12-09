export interface GameStatDay {
  date: string;
  unique_installs: number;
}

export interface GameStatsResponse {
  days: GameStatDay[];
  has_data: boolean;
}

export function normalizeGameStats(value: unknown): GameStatsResponse {
  if (
    typeof value !== "object" ||
    value === null ||
    !Array.isArray((value as GameStatsResponse).days)
  ) {
    throw new Error("Сервер вернул данные статистики в неверном формате.");
  }
  const days = (value as GameStatsResponse).days;
  if (
    days.length !== 30 ||
    days.some(
      (day) =>
        typeof day?.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day.date) ||
        !Number.isSafeInteger(day.unique_installs) ||
        day.unique_installs < 0,
    )
  ) {
    throw new Error("Сервер вернул неполный ряд статистики.");
  }
  return {
    days,
    has_data: days.some((day) => day.unique_installs > 0),
  };
}

export function formatUtcDay(
  date: string,
  options: Intl.DateTimeFormatOptions = {},
) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    ...options,
  }).format(new Date(`${date}T00:00:00Z`));
}
