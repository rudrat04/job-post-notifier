import { contentId } from "../dedupe";
import { htmlToText, request } from "../http";
import type { Job, Salary, Source } from "../types";
import { toSalary } from "./salary";

const REMOTE = /\b(?:remote|work from home|work-from-home|wfh)\b/i;

export interface Raw {
  externalId: string;
  company?: string;
  title: string;
  location?: string;
  url: string;
  postedAt?: string;
  description?: string;
  remote?: boolean;
  salary?: Salary;
}

export function toJob(source: Source, r: Raw): Job {
  const title = htmlToText(r.title);
  const company = htmlToText(r.company ?? "") || "Unknown company";
  const description = r.description ? htmlToText(r.description) : undefined;
  const location = htmlToText(r.location ?? "");
  const remote = r.remote ?? REMOTE.test(`${title} ${location} ${description ?? ""}`);
  return {
    id: contentId(company, title),
    externalId: r.externalId,
    company,
    title,
    location: remote && !REMOTE.test(location) ? `Remote${location ? ` (${location})` : ""}` : location,
    remote,
    url: r.url,
    source,
    postedAt: r.postedAt,
    description,
    ...(r.salary ? { salary: r.salary } : {}),
  };
}

// ---------------------------------------------------------------- JSearch (RapidAPI)
interface JSearchResponse {
  /** /search-v2 nests the jobs: { data: { jobs: [...], cursor } }. */
  data?: { jobs?: JSearchJob[] };
}

type JSearchJob = NonNullable<LegacyJSearchResponse["data"]>[number];

interface LegacyJSearchResponse {
  data?: {
    job_id: string;
    job_title: string;
    employer_name?: string;
    job_city?: string;
    job_state?: string;
    job_country?: string;
    job_is_remote?: boolean;
    job_description?: string;
    job_apply_link: string;
    job_posted_at_datetime_utc?: string;
    job_location?: string;
    job_min_salary?: number | null;
    job_max_salary?: number | null;
    job_salary_currency?: string | null;
    job_salary_period?: string | null;
  }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** JSearch answers 429 to parallel requests, so they go out one at a time, spaced apart. */
let jsearchQueue: Promise<unknown> = Promise.resolve();
const JSEARCH_GAP_MS = 1500;
/** /search-v2 scrapes live, and broad queries (e.g. "... in India") can take well over 20s. */
const JSEARCH_TIMEOUT_MS = 60_000;

export async function searchJSearch(
  apiKey: string,
  query: string,
  where: string,
  dayRange: number,
): Promise<Job[]> {
  const params = new URLSearchParams({
    query: `${query} in ${where}`,
    num_pages: "1",
    country: "in",
    // max_age_days 0 means "no limit", so it maps to "all", not "today".
    date_posted: dayRange <= 0 ? "all" : dayRange <= 1 ? "today" : dayRange <= 3 ? "3days" : dayRange <= 7 ? "week" : "month",
  });
  // No retries: every attempt counts against the monthly quota.
  const call = jsearchQueue.then(() =>
    request(
      `https://jsearch.p.rapidapi.com/search-v2?${params}`,
      { headers: { "x-rapidapi-key": apiKey, "x-rapidapi-host": "jsearch.p.rapidapi.com" } },
      0,
      JSEARCH_TIMEOUT_MS,
    ),
  );
  jsearchQueue = call.catch(() => {}).then(() => sleep(JSEARCH_GAP_MS));
  const data = (await (await call).json()) as JSearchResponse;
  return (data.data?.jobs ?? []).map((r) =>
    toJob("jsearch", {
      externalId: r.job_id,
      company: r.employer_name,
      title: r.job_title,
      location: [r.job_city, r.job_state, r.job_country].filter(Boolean).join(", ") || r.job_location,
      url: r.job_apply_link,
      postedAt: r.job_posted_at_datetime_utc,
      description: r.job_description,
      remote: r.job_is_remote,
      salary: toSalary(r.job_min_salary, r.job_max_salary, r.job_salary_currency, r.job_salary_period),
    }),
  );
}
