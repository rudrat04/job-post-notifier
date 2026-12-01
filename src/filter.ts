import type { Filters } from "./config";
import type { Job, MatchedJob } from "./types";
import { yearlyMax } from "./sources/salary";

/** Lowercase and fold curly apostrophes so "Founder’s" matches "founder's". */
const normalize = (s: string) => s.toLowerCase().replace(/[‘’`´]/g, "'");

function anyOf(patterns: string[]): RegExp | null {
  if (!patterns.length) return null;
  return new RegExp(`(?<![\\w])(?:${patterns.join("|")})(?![\\w])`, "i");
}

// Words that only say "remote" and name no country or region.
const REMOTE_ONLY = /\b(?:remote|anywhere|worldwide|global|work from home|wfh|fully|first|only|distributed)\b|[-–—,()/|:;.\s]/gi;

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15,
};
const NUM = `(\\d{1,2}|${Object.keys(WORD_NUMBERS).join("|")})`;
const YRS = "(?:years?|yrs)['’]?";
// "4-6 years", "one to three years": counts by the lower end, and is taken out of the
// text first so its upper end isn't read again as "6 years".
const RANGE = new RegExp(`\\b${NUM}\\s*(?:-|–|—|to)\\s*${NUM}\\+?\\s*${YRS}`, "gi");
const YEARS_PATTERNS = [
  // "5+ years", "5 plus years", "5 or more years"
  new RegExp(`\\b${NUM}\\s*(?:\\+|plus|or more)\\s*${YRS}`, "gi"),
  // "minimum 7 years", "at least three years"
  new RegExp(`(?:minimum|min\\.?|at least)\\s*(?:of\\s*)?${NUM}\\s*${YRS}`, "gi"),
  // "7 years of experience", "about three years of consulting experience"
  new RegExp(`\\b${NUM}\\s*${YRS}\\s*(?:of\\s+)?(?:[\\w-]+\\s+){0,4}experience`, "gi"),
];
const toNumber = (s: string) => WORD_NUMBERS[s.toLowerCase()] ?? Number(s);

/**
 * How many years of experience the posting asks for, if it says. When a posting names
 * several ("6-10 years in sales, including 3+ years closing"), the largest counts: the
 * smaller numbers are usually sub-requirements of the main one.
 */
export function minExperienceYears(job: Pick<Job, "url" | "description">): number | null {
  const fromUrl = job.url.match(/(\d{1,2})-to-\d{1,2}-years/i);
  if (fromUrl) return Number(fromUrl[1]);
  const description = job.description ?? "";
  const ranges = [...description.matchAll(RANGE)].map((m) => toNumber(m[1]));
  const text = description.replace(RANGE, " ");
  const found = [...ranges, ...YEARS_PATTERNS.flatMap((re) => [...text.matchAll(re)].map((m) => toNumber(m[1])))]
    // Ignore "15 years ago"-style company history and typos like "50 years".
    .filter((n) => n > 0 && n <= 20);
  return found.length ? Math.max(...found) : null;
}

export function buildMatcher(filters: Filters) {
  const titles = anyOf(filters.titles);
  const combos = filters.title_combos.map((groups) => groups.map((g) => anyOf(g)!));
  const excludeTitle = anyOf(filters.exclude_title);
  const excludeDesc = anyOf(filters.exclude_description);
  const include = anyOf(filters.include_keywords);
  const cities = anyOf(filters.locations.cities);
  const regions = anyOf(filters.locations.remote_regions);
  const loc = filters.locations;
  const maxAgeMs = filters.max_age_days * 86_400_000;

  return function match(job: Job, now = Date.now()): MatchedJob | null {
    const title = normalize(job.title);
    const desc = normalize(job.description ?? "");
    const location = normalize(job.location);

    if (maxAgeMs) {
      const posted = job.postedAt ? Date.parse(job.postedAt) : NaN;
      if (Number.isNaN(posted) ? !filters.keep_undated : now - posted > maxAgeMs) return null;
    }

    const titleOk = titles?.test(title) || combos.some((groups) => groups.every((g) => g.test(title)));
    if (!titleOk) return null;
    if (excludeTitle?.test(title)) return null;
    if (excludeDesc?.test(desc)) return null;
    if (include && !include.test(title) && !include.test(desc)) return null;
    if (job.salary?.currency) {
      const floor = filters.min_salary[job.salary.currency];
      const top = yearlyMax(job.salary);
      if (floor && top !== undefined && top < floor) return null;
    }
    if (filters.max_experience_years) {
      const years = minExperienceYears(job);
      if (years !== null && years > filters.max_experience_years) return null;
    }

    if (!location.trim()) {
      return loc.keep_missing ? { ...job, locationMissing: true } : null;
    }
    const remote = job.remote || /\bremote\b/.test(location);
    const ok =
      cities?.test(location) ||
      (remote && loc.remote_any_region) ||
      (remote && regions?.test(location)) ||
      (remote && loc.remote_anywhere && location.replace(REMOTE_ONLY, "") === "");
    return ok ? { ...job, locationMissing: false } : null;
  };
}
