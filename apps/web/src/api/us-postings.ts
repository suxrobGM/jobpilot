import { z } from "zod/v4";

const posting = z.object({
  country: z.literal("US"),
  status: z.literal("active"),
  title: z.string().min(1),
  organization: z.string().min(1),
  url: z.url({ protocol: /^https$/ }).refine((url) => !/[,\s]/.test(url)),
  locations: z.array(z.object({ label: z.string().nullable() })),
});

export async function searchUsPostings(title: string, signal: AbortSignal) {
  const url = new URL("https://api.thejobsapi.com/v1/demo/jobs");
  url.searchParams.set("title", title);
  url.searchParams.set("limit", "10");
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) {
    throw new Error("Search failed");
  }
  const { jobs } = z.object({ jobs: z.array(z.unknown()) }).parse(await response.json());
  return jobs.flatMap((job) => {
    const result = posting.safeParse(job);
    return result.success ? [result.data] : [];
  });
}
