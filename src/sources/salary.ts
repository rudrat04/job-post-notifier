import type { Salary } from "../types";

const INTERVALS: Record<string, Salary["interval"]> = {
  year: "yearly", yearly: "yearly", annual: "yearly", annually: "yearly",
  month: "monthly", monthly: "monthly",
  week: "weekly", weekly: "weekly",
  day: "daily", daily: "daily",
  hour: "hourly", hourly: "hourly",
};

/** Builds a Salary from a board's loose fields, or undefined when it gives no amount. */
export function toSalary(
  min: unknown,
  max: unknown,
  currency: unknown,
  interval: unknown,
): Salary | undefined {
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN);
  const lo = num(min);
  const hi = num(max);
  const s: Salary = {};
  if (Number.isFinite(lo) && lo > 0) s.min = lo;
  if (Number.isFinite(hi) && hi > 0) s.max = hi;
  if (s.min === undefined && s.max === undefined) return undefined;
  if (typeof currency === "string" && currency.trim()) s.currency = currency.trim().toUpperCase();
  s.interval = typeof interval === "string" ? (INTERVALS[interval.trim().toLowerCase()] ?? "yearly") : "yearly";
  return s;
}

const PER_YEAR: Record<NonNullable<Salary["interval"]>, number> = {
  yearly: 1,
  monthly: 12,
  weekly: 52,
  daily: 260,
  hourly: 2080,
};

/** The top of the stated pay range, per year. */
export function yearlyMax(s: Salary): number | undefined {
  const top = s.max ?? s.min;
  return top === undefined ? undefined : top * PER_YEAR[s.interval ?? "yearly"];
}
