import { getJson } from "../http";
import type { Job } from "../types";
import { toJob } from "./aggregators";
import { toSalary } from "./salary";

/**
 * Free remote-job boards with public JSON APIs and no key. Every job on them is
 * remote, so they're the main source of remote roles outside India. Each asks to be
 * credited with a link back, which the digest does by linking to their job pages.
 */

// ---------------------------------------------------------------- Remotive
interface RemotiveJob {
  id: number | string;
  url: string;
  title: string;
  company_name?: string;
  publication_date?: string;
  candidate_required_location?: string;
  description?: string;
}

/**
 * Remotive asks for at most about 4 calls a day, so a run makes exactly one call and
 * takes the whole free feed (small, and delayed by 24 hours) instead of searching.
 */
export async function fetchRemotive(): Promise<Job[]> {
  const data = await getJson<{ jobs?: RemotiveJob[] }>("https://remotive.com/api/remote-jobs");
  return (data.jobs ?? []).map((r) =>
    toJob("remotive", {
      externalId: String(r.id),
      company: r.company_name,
      title: r.title,
      location: r.candidate_required_location,
      url: r.url,
      // Remotive gives UTC times without a zone.
      postedAt: r.publication_date ? `${r.publication_date.replace(/Z$/, "")}Z` : undefined,
      description: r.description,
      remote: true,
    }),
  );
}

// ---------------------------------------------------------------- Himalayas
interface HimalayasJob {
  guid: string;
  title: string;
  companyName?: string;
  applicationLink?: string;
  /** Unix seconds. */
  pubDate?: string | number;
  /** Countries the hire must be in; empty means anywhere. */
  locationRestrictions?: string[];
  description?: string;
  minSalary?: number | null;
  maxSalary?: number | null;
  currency?: string | null;
  salaryPeriod?: string | null;
}

/** One page (20 jobs) of Himalayas search per query, newest first. */
export async function searchHimalayas(query: string): Promise<Job[]> {
  const params = new URLSearchParams({ q: query, sort: "recent" });
  const data = await getJson<{ jobs?: HimalayasJob[] }>(`https://himalayas.app/jobs/api/search?${params}`);
  return (data.jobs ?? []).map((r) => {
    const secs = Number(r.pubDate);
    return toJob("himalayas", {
      externalId: r.guid,
      company: r.companyName,
      title: r.title,
      location: (r.locationRestrictions ?? []).join(", "),
      url: r.guid || r.applicationLink || "",
      postedAt: Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000).toISOString() : undefined,
      description: r.description,
      remote: true,
      salary: toSalary(r.minSalary, r.maxSalary, r.currency, r.salaryPeriod),
    });
  });
}

// ---------------------------------------------------------------- Jobicy
interface JobicyJob {
  id: number | string;
  url: string;
  jobTitle: string;
  companyName?: string;
  jobGeo?: string;
  pubDate?: string;
  jobDescription?: string;
}

/**
 * Jobicy's feed adds about 100 jobs an hour, so the latest-jobs list is useless on
 * its own; a tag search per query finds the relevant ones.
 */
export async function searchJobicy(query: string): Promise<Job[]> {
  const params = new URLSearchParams({ count: "100", tag: query });
  const data = await getJson<{ jobs?: JobicyJob[] }>(`https://jobicy.com/api/jobs?${params}`);
  return (data.jobs ?? []).map((r) =>
    toJob("jobicy", {
      externalId: String(r.id),
      company: r.companyName,
      title: r.jobTitle,
      location: r.jobGeo?.replace(/\s*,\s*/g, ", "),
      url: r.url,
      postedAt: r.pubDate,
      description: r.jobDescription,
      remote: true,
    }),
  );
}
