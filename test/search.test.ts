import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchConfig } from "../src/config";
import { searchJSearch } from "../src/sources/aggregators";
import { planSearches } from "../src/sources/search";

const config: SearchConfig = {
  queries: ["revops", "gtm"],
  workable: { locations: ["India"] },
  jsearch: { queries: ["revops", "gtm", "chief of staff"], where: ["India"], max_requests: 2 },
};

describe("planSearches", () => {
  it("skips keyed sources without keys and names them", () => {
    const { tasks, skipped } = planSearches(config, 2, {});
    expect(tasks).toHaveLength(2); // Workable only
    expect(skipped).toHaveLength(1);
  });

  const HALF_DAY = 12 * 3_600_000;
  const jsearchLabels = (now: number) =>
    planSearches(config, 2, { RAPIDAPI_KEY: "r" }, null, { now })
      .tasks.filter((t) => t.label.startsWith("JSearch"))
      .map((t) => t.label);

  it("caps JSearch requests per run and rotates through the queries", () => {
    expect(jsearchLabels(0)).toEqual(['JSearch "revops" in India', 'JSearch "gtm" in India']);
    expect(jsearchLabels(HALF_DAY)).toEqual(['JSearch "chief of staff" in India', 'JSearch "revops" in India']);
    expect(jsearchLabels(2 * HALF_DAY)).toEqual(['JSearch "gtm" in India', 'JSearch "chief of staff" in India']);
  });

  it("skips JSearch when told to, to save quota", () => {
    const { tasks, skipped } = planSearches(config, 2, { RAPIDAPI_KEY: "r" }, null, { jsearch: false });
    expect(tasks.some((t) => t.label.startsWith("JSearch"))).toBe(false);
    expect(skipped).toHaveLength(1);
  });
});

function mockFetch(body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("aggregator adapters", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps JSearch results", async () => {
    const fn = mockFetch({
      data: { jobs: [
        {
          job_id: "abc",
          job_title: "Chief of Staff",
          employer_name: "Gamma",
          job_city: "Bengaluru",
          job_state: "Karnataka",
          job_country: "IN",
          job_is_remote: false,
          job_description: "Support the CEO",
          job_apply_link: "https://gamma.example/apply",
          job_posted_at_datetime_utc: "2026-10-21T05:00:00Z",
        },
      ] },
    });
    const [j] = await searchJSearch("key", "chief of staff", "India", 2);
    expect(j).toMatchObject({ company: "Gamma", location: "Bengaluru, Karnataka, IN", remote: false, source: "jsearch" });
    expect(String((fn.mock.calls[0] as unknown[])[0])).toContain("jsearch.p.rapidapi.com/search-v2?");
  });

  it("returns nothing for an empty response", async () => {
    mockFetch({});
    expect(await searchJSearch("key", "x", "India", 2)).toEqual([]);
  });

  it("does not retry a failed JSearch request", async () => {
    const fn = vi.fn(async () => new Response("", { status: 429 }));
    vi.stubGlobal("fetch", fn);
    await expect(searchJSearch("key", "x", "India", 2)).rejects.toThrow("429");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("JobSpy", () => {
  it("parses JSON lines and skips bad ones", async () => {
    const { parseJobspyLines } = await import("../src/sources/jobspy");
    const jobs = parseJobspyLines(
      [
        JSON.stringify({ site: "linkedin", title: "Sales Enablement Manager", company: "Acme Pvt Ltd", location: "Mumbai Metropolitan Region", date_posted: "2026-10-21", is_remote: false, job_url: "https://linkedin.com/jobs/view/1" }),
        "not json",
        JSON.stringify({ title: "No url" }),
        JSON.stringify({ site: "naukri", title: "RevOps Lead", company: "Beta", location: "Pune", is_remote: true, job_url: "https://naukri.com/2" }),
        "",
      ].join("\n"),
    );
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ company: "Acme Pvt Ltd", source: "jobspy", location: "Mumbai Metropolitan Region", postedAt: "2026-10-21" });
    expect(jobs[1]).toMatchObject({ remote: true, location: "Remote (Pune)" });
  });

  it("is skipped when the CLI isn't installed, planned when it is", () => {
    const cfg: SearchConfig = {
      queries: ["x"],
      jobspy: { sites: ["linkedin"], queries: ["a", "b"], where: ["Mumbai", "Pune"], remote_where: ["India"], results_per_site: 10 },
    };
    const missing = planSearches(cfg, 2, {}, null);
    expect(missing.tasks).toHaveLength(0);
    expect(missing.skipped[0]).toMatch(/JobSpy/);
    const present = planSearches(cfg, 2, {}, "jobspy");
    expect(present.tasks).toHaveLength(6); // (2 cities + remote India) × 2 queries
    expect(present.tasks.every((t) => t.group === "jobspy")).toBe(true);
  });
});

describe("remote boards", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("plans one Remotive call per run and one Himalayas and Jobicy search per query", () => {
    const cfg: SearchConfig = {
      queries: ["x"],
      remote_boards: { remotive: true, himalayas: true, jobicy: true, queries: ["a", "b"] },
    };
    const labels = planSearches(cfg, 2, {}).tasks.map((t) => t.label);
    expect(labels.filter((l) => l.startsWith("Remotive"))).toHaveLength(1);
    expect(labels.filter((l) => l.startsWith("Himalayas"))).toEqual(['Himalayas "a"', 'Himalayas "b"']);
    expect(labels.filter((l) => l.startsWith("Jobicy"))).toHaveLength(2);
  });

  it("reads Remotive jobs as remote, with UTC dates", async () => {
    const { fetchRemotive } = await import("../src/sources/remote-boards");
    mockFetch({ jobs: [{ id: 1, url: "https://remotive.com/j/1", title: "Chief of Staff", company_name: "Acme", publication_date: "2026-11-29T18:56:57", candidate_required_location: "USA" }] });
    const [j] = await fetchRemotive();
    expect(j).toMatchObject({ source: "remotive", remote: true, location: "Remote (USA)", postedAt: "2026-11-29T18:56:57Z" });
  });

  it("reads Himalayas jobs, with unix dates and location limits", async () => {
    const { searchHimalayas } = await import("../src/sources/remote-boards");
    mockFetch({ jobs: [
      { guid: "https://himalayas.app/a", title: "GTM Engineer", companyName: "Beta", pubDate: "1795110357", locationRestrictions: [] },
      { guid: "https://himalayas.app/b", title: "Account Executive", companyName: "Gamma", pubDate: 1795110357, locationRestrictions: ["United States", "Canada"] },
    ] });
    const [a, b] = await searchHimalayas("gtm");
    expect(a).toMatchObject({ source: "himalayas", location: "Remote", url: "https://himalayas.app/a", postedAt: new Date(1795110357000).toISOString() });
    expect(b.location).toBe("Remote (United States, Canada)");
  });

  it("reads Jobicy jobs", async () => {
    const { searchJobicy } = await import("../src/sources/remote-boards");
    mockFetch({ jobs: [{ id: 7, url: "https://jobicy.com/jobs/7", jobTitle: "Product Marketing Manager", companyName: "Delta", jobGeo: "France,  Germany", pubDate: "2026-12-01T10:29:03+00:00" }] });
    const [j] = await searchJobicy("product marketing");
    expect(j).toMatchObject({ source: "jobicy", location: "Remote (France, Germany)", remote: true });
  });
});

describe("pay", () => {
  it("reads JobSpy pay fields", async () => {
    const { parseJobspyLines } = await import("../src/sources/jobspy");
    const [j] = parseJobspyLines(
      JSON.stringify({ site: "naukri", title: "Account Executive", company: "Aditi", location: "Navi Mumbai", job_url: "https://naukri.com/1", min_amount: 240000, max_amount: 300000, currency: "INR", interval: "yearly" }),
    );
    expect(j.salary).toEqual({ min: 240000, max: 300000, currency: "INR", interval: "yearly" });
  });

  it("annualises pay and ignores empty amounts", async () => {
    const { toSalary, yearlyMax } = await import("../src/sources/salary");
    expect(yearlyMax(toSalary(20000, 30000, "inr", "month")!)).toBe(360000);
    expect(toSalary(null, null, "INR", "yearly")).toBeUndefined();
  });
});
