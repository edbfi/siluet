import { createHash } from "node:crypto";
import { tabulate } from "../../../../src/lib/shared/media-catalog/projection-tables.ts";
import {
	decodeToapisPricingFeed,
	type ToapisPricingFeed,
} from "../../../../src/lib/shared/pricing/toapis-feed.ts";
import {
	bestEffortGuides,
	conversionSourceUrl,
	type GuideSpec,
	type PricingPage,
	readCreditConversion,
	requiredGuides,
} from "./catalog.ts";
import { readGuide, toapisGuideUrl } from "./guide.ts";

/** The site asked the collector to slow down or prove it is a browser: read nothing more. */
class Throttled extends Error {}

type SourceFetch = (url: string, init: RequestInit) => Promise<Response>;
const maxBodyBytes = 512 * 1024;

type ReceivedPage = PricingPage & { receivedMs: number };
type Gap = "unavailable" | "changed";
type Guide = { spec: GuideSpec; page: ReceivedPage; read: ReturnType<typeof readGuide> };

/** `publish.sh`'s ToAPIs feed limit, applied to the compact JSON the workflow hands it plus its newline. */
const publishedByteLimit = 16 * 1024;
const publishedBytes = (feed: ToapisPricingFeed) =>
	new TextEncoder().encode(`${JSON.stringify(feed)}\n`).byteLength;

async function readPublicPage(
	fetchSource: SourceFetch,
	url: string,
	clock: () => Date,
	mediaType: "text/html" | "text/markdown",
) {
	const response = await fetchSource(url, {
		method: "GET",
		credentials: "omit",
		redirect: "error",
		headers: { Accept: mediaType, "Accept-Language": "en" },
		signal: AbortSignal.timeout(5_000),
	});
	const receivedMs = clock().getTime();
	const { body, headers, status } = response;
	if (headers.get("cf-mitigated") === "challenge") {
		await body?.cancel().catch(() => {});
		throw new Throttled("The ToAPIs public page returned a challenge.");
	}
	if (status !== 200) {
		await body?.cancel().catch(() => {});
		const message = `ToAPIs public page unavailable (HTTP ${status}).`;
		throw status === 429 ? new Throttled(message) : new Error(message);
	}
	if (!body || headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== mediaType) {
		await body?.cancel().catch(() => {});
		throw new Error(`Expected ${mediaType} from the ToAPIs public page.`);
	}
	const age = headers.get("age");
	const cacheAgeSeconds = age === null ? null : Number(age);
	if (age !== null && (!/^\d+$/.test(age) || !Number.isSafeInteger(cacheAgeSeconds))) {
		await body.cancel().catch(() => {});
		throw new Error("Invalid ToAPIs public page cache age.");
	}

	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let bytesRead = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return { bytes: Buffer.concat(chunks, bytesRead), cacheAgeSeconds, receivedMs };
			bytesRead += value.byteLength;
			if (bytesRead > maxBodyBytes) throw new Error("ToAPIs public page exceeds the size limit.");
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel().catch(() => {});
		throw error;
	} finally {
		reader.releaseLock();
	}
}

async function readPage(
	fetchSource: SourceFetch,
	url: string,
	clock: () => Date,
): Promise<ReceivedPage> {
	const { bytes, ...timing } = await readPublicPage(fetchSource, url, clock, "text/html");
	return { html: new TextDecoder("utf-8", { fatal: true }).decode(bytes), ...timing };
}

async function ordinaryMarkdownGap(
	evidence: NonNullable<GuideSpec["ordinaryTask"]>,
	fetchSource: SourceFetch,
	clock: () => Date,
): Promise<Gap | undefined> {
	if (!evidence.markdownSha256) return "changed";
	try {
		const { bytes } = await readPublicPage(
			fetchSource,
			evidence.markdownUrl,
			clock,
			"text/markdown",
		);
		if (createHash("sha256").update(bytes).digest("hex") !== evidence.markdownSha256)
			return "changed";
	} catch {
		// The separate docs host can fail while the model-guide site is still reachable.
		return "unavailable";
	}
}

function receiptDelay(page: ReceivedPage, observedMs: number) {
	const elapsed = Math.floor(observedMs / 1000) - Math.floor(page.receivedMs / 1000);
	if (elapsed < 0) throw new Error("Clock moved back while collecting ToAPIs prices.");
	return elapsed;
}

export async function collectToapisPricing(
	fetchSource: SourceFetch = fetch,
	now: Date | (() => Date) = () => new Date(),
	bestEffort: readonly GuideSpec[] = bestEffortGuides,
): Promise<ToapisPricingFeed> {
	const clock = typeof now === "function" ? now : () => now;
	const conversion = await readPage(fetchSource, conversionSourceUrl, clock);
	const creditsPerUsd = readCreditConversion(conversion);
	const required: Guide[] = [];
	for (const spec of requiredGuides) {
		const page = await readPage(fetchSource, toapisGuideUrl(spec.slug), clock);
		required.push({ spec, page, read: readGuide(page.html, spec) });
	}
	// Any other guide that fails is left out of this run as a gap; its model's price stays unknown.
	const gaps: Record<string, Gap> = {};
	const read: Guide[] = [];
	let throttled = false;
	for (const spec of bestEffort) {
		if (throttled) {
			gaps[spec.model] = "unavailable";
			continue;
		}
		if (spec.ordinaryTask) {
			const gap = await ordinaryMarkdownGap(spec.ordinaryTask, fetchSource, clock);
			if (gap) {
				gaps[spec.model] = gap;
				continue;
			}
		}
		let page: ReceivedPage;
		try {
			page = await readPage(fetchSource, toapisGuideUrl(spec.slug), clock);
		} catch (error) {
			throttled = error instanceof Throttled;
			gaps[spec.model] = "unavailable";
			continue;
		}
		try {
			read.push({ spec, page, read: readGuide(page.html, spec) });
		} catch {
			gaps[spec.model] = "changed";
		}
	}
	const observed = clock();
	const observedMs = observed.getTime();
	const age = (page: ReceivedPage) => {
		const receiptDelaySeconds = receiptDelay(page, observedMs);
		if (
			page.cacheAgeSeconds !== null &&
			(receiptDelaySeconds + page.cacheAgeSeconds) * 1000 > observedMs
		)
			throw new Error("Invalid ToAPIs public page cache age.");
		return { cacheAgeSeconds: page.cacheAgeSeconds, receiptDelaySeconds };
	};
	const snapshot = (guides: readonly Guide[], gapsNow: Readonly<Record<string, Gap>>) => {
		const { rows, tables } = tabulate(
			guides.flatMap(({ spec, read }) =>
				read.rates.map(({ tier, usd }) => ({
					model: spec.model,
					// Feed-only dimension. Resolution-only readers must miss this unit price.
					tier: spec.ordinaryTask ? { ...tier, basis: "delivered" } : tier,
					usd,
				})),
			),
			{ tables: ["model", "tier"] },
		);
		const feed = decodeToapisPricingFeed({
			provider: "toapis",
			observedAt: observed.toISOString().replace(/\.\d{3}Z$/, "Z"),
			creditsPerUsd,
			conversion: age(conversion),
			models: Object.fromEntries(
				guides.map(({ spec, page, read }) => [
					spec.model,
					{
						source: spec.slug,
						unit: spec.unit,
						...age(page),
						...(read.references && { references: read.references }),
					},
				]),
			),
			gaps: gapsNow,
			tables,
			rows,
		});
		return feed && publishedBytes(feed) <= publishedByteLimit ? feed : undefined;
	};
	// Each best-effort guide joins only if the feed still decodes and fits once it does, with
	// every guide not yet accepted counted as the longest gap reason, so later gaps cannot overflow it.
	const accepted = [...required];
	const worstGaps = (joining?: Guide) =>
		Object.fromEntries(
			bestEffort
				.filter(({ model }) => model !== joining?.spec.model)
				.filter(({ model }) => !accepted.some(({ spec }) => spec.model === model))
				.map(({ model }) => [model, "unavailable" as const]),
		);
	if (!snapshot(accepted, worstGaps())) throw new Error("Invalid ToAPIs pricing snapshot.");
	for (const guide of read) {
		let fits = false;
		try {
			fits = !!snapshot([...accepted, guide], worstGaps(guide));
		} catch {}
		if (fits) accepted.push(guide);
		else gaps[guide.spec.model] = "changed";
	}
	const feed = snapshot(accepted, gaps);
	if (!feed) throw new Error("Invalid ToAPIs pricing snapshot.");
	return feed;
}

if (import.meta.main) {
	try {
		console.log(JSON.stringify(await collectToapisPricing(), null, "\t"));
	} catch (error) {
		console.error(error instanceof Error ? error.message : "ToAPIs pricing collection failed.");
		process.exitCode = 1;
	}
}
