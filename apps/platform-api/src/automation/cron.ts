export const assertIanaTimeZone = (timeZone: string): string => {
  if (timeZone.trim().length === 0) throw new Error("时区不能为空");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
  } catch {
    throw new Error(`无法识别的时区 ${timeZone}`);
  }
  return timeZone;
};

const range = (min: number, max: number): number[] => {
  const values: number[] = [];
  for (let value = min; value <= max; value += 1) values.push(value);
  return values;
};

const parseField = (raw: string, min: number, max: number): Set<number> => {
  if (raw === "*") return new Set(range(min, max));
  const values = new Set<number>();
  for (const item of raw.split(",")) {
    const stepMatch = /^(\*|\d+(?:-\d+)?)\/(\d+)$/.exec(item);
    if (stepMatch) {
      const step = Number(stepMatch[2]);
      if (!Number.isInteger(step) || step < 1)
        throw new Error(`cron 步长无效：${raw}`);
      let start = min;
      let end = max;
      if (stepMatch[1] !== "*") {
        const bounds = (stepMatch[1] ?? "").split("-").map(Number);
        start = bounds[0] ?? min;
        end = bounds[1] ?? max;
      }
      if (start < min || end > max || start > end)
        throw new Error(`cron 字段越界：${raw}`);
      for (let value = start; value <= end; value += step) values.add(value);
      continue;
    }
    const span = /^(\d+)-(\d+)$/.exec(item);
    if (span) {
      const start = Number(span[1]);
      const end = Number(span[2]);
      if (start < min || end > max || start > end)
        throw new Error(`cron 字段越界：${raw}`);
      for (const value of range(start, end)) values.add(value);
      continue;
    }
    if (!/^\d+$/.test(item)) throw new Error(`cron 字段无效：${raw}`);
    const value = Number(item);
    if (value < min || value > max) throw new Error(`cron 字段越界：${raw}`);
    values.add(value);
  }
  return values;
};

export type ParsedCron = {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
};

export const parseFiveFieldCron = (expression: string): ParsedCron => {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("cron 必须是 5 段（分 时 日 月 周）");
  return {
    minute: parseField(parts[0] ?? "", 0, 59),
    hour: parseField(parts[1] ?? "", 0, 23),
    dayOfMonth: parseField(parts[2] ?? "", 1, 31),
    month: parseField(parts[3] ?? "", 1, 12),
    dayOfWeek: parseField(parts[4] ?? "", 0, 6),
  };
};

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const zonedParts = (date: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const weekday = WEEKDAYS[map.weekday ?? ""];
  if (weekday === undefined) throw new Error("无法解析星期");
  return {
    minute: Number(map.minute),
    hour: Number(map.hour),
    day: Number(map.day),
    month: Number(map.month),
    weekday,
  };
};

export const nextCronUtc = (
  expression: string,
  timeZone: string,
  after: Date,
): Date => {
  assertIanaTimeZone(timeZone);
  const parsed = parseFiveFieldCron(expression);
  let cursor = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
  const deadline = cursor.getTime() + 366 * 24 * 60 * 60_000;
  while (cursor.getTime() <= deadline) {
    const zoned = zonedParts(cursor, timeZone);
    if (
      parsed.minute.has(zoned.minute) &&
      parsed.hour.has(zoned.hour) &&
      parsed.dayOfMonth.has(zoned.day) &&
      parsed.month.has(zoned.month) &&
      parsed.dayOfWeek.has(zoned.weekday)
    )
      return cursor;
    cursor = new Date(cursor.getTime() + 60_000);
  }
  throw new Error("cron 在一年内没有下一次执行时间");
};
