import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parsePricingInstant } from "../../src/lib/shared/pricing/feed";
import { decodePoyoBasis, poyoBasisByteLimit } from "../../src/lib/shared/pricing/poyo-basis";
import {
	decodePoyoPricingFeed,
	type PoyoPricingFeed,
	poyoConfirmationMs,
	poyoFeedExpiryMs,
} from "../../src/lib/shared/pricing/poyo-feed";
import {
	decodeToapisPricingFeed,
	toapisFeedExpiryMs,
	toapisModelRates,
} from "../../src/lib/shared/pricing/toapis-feed";
import { poyoBasisPairs } from "./local-feed";

const day = 24 * 60 * 60 * 1000;
// Published blobs, trailing LF included, as publish.sh limits them. Bundled files are local.
const publishedPoyoByteLimit = 64 * 1024;
const publishedToapisByteLimit = 16 * 1024;
const bundledByteLimit = 256 * 1024;

type Level = "notice" | "warning" | "error";
export type FreshnessCheck = { level: Level; message: string };
export type FreshnessOptions = {
	poyo?: string;
	toapis?: string;
	bundledPoyo?: string;
	bundledToapis?: string;
	/** D11 release check only. Scheduled freshness checks allow best-effort gaps. */
	requireNanoBanana3?: boolean;
	/** The price basis beside the published Poyo.ai feed, and beside the bundled feed on main. */
	poyoBasis?: string;
	bundledPoyoBasis?: string;
	warnWithinDays: number;
	failWithinDays: number;
};

type Evidence = { evidenceMs: number; expiresMs: number };
type Feed = {
	label: string;
	byteLimit: number;
	read: (value: unknown) => Evidence | undefined;
};

function poyoEvidence(feed: PoyoPricingFeed | undefined): Evidence | undefined {
	if (!feed) return;
	return { evidenceMs: poyoConfirmationMs(feed), expiresMs: poyoFeedExpiryMs(feed) };
}

/** A ToAPIs feed's earliest page observation, across the models it carries, sets its expiry. */
function toapisEvidence(value: unknown): Evidence | undefined {
	const feed = decodeToapisPricingFeed(value);
	if (!feed) return;
	return { evidenceMs: parsePricingInstant(feed.observedAt), expiresMs: toapisFeedExpiryMs(feed) };
}

const feeds = {
	poyo: {
		label: "Published PoYo rates",
		byteLimit: publishedPoyoByteLimit,
		read: (value) => poyoEvidence(decodePoyoPricingFeed(value)),
	},
	toapis: {
		label: "Published ToAPIs rates",
		byteLimit: publishedToapisByteLimit,
		read: toapisEvidence,
	},
	bundledPoyo: {
		label: "Bundled PoYo rates on main",
		byteLimit: bundledByteLimit,
		read: (value) => poyoEvidence(decodePoyoPricingFeed(value)),
	},
	bundledToapis: {
		label: "Bundled ToAPIs rates on main",
		byteLimit: bundledByteLimit,
		read: toapisEvidence,
	},
} satisfies Record<string, Feed>;

/** Read a feed file. `undefined` means the file does not exist, `null` that it is unusable. */
async function readJson(path: string, byteLimit: number): Promise<unknown> {
	const file = Bun.file(path);
	if (!(await file.exists())) return;
	try {
		const bytes = await file.slice(0, byteLimit + 1).arrayBuffer();
		if (bytes.byteLength > byteLimit) return null;
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		return null;
	}
}

function classify(
	{ label }: Feed,
	evidence: Evidence | undefined,
	nowMs: number,
	{ warnWithinDays, failWithinDays }: FreshnessOptions,
): FreshnessCheck {
	if (!evidence) return { level: "error", message: `${label} are missing or invalid.` };
	if (evidence.evidenceMs > nowMs) {
		return { level: "error", message: `${label} are dated in the future.` };
	}
	const expires = new Date(evidence.expiresMs).toISOString().replace(".000Z", "Z");
	const daysLeft = (evidence.expiresMs - nowMs) / day;
	const message = `${label} expire ${expires} (${daysLeft.toFixed(1)} days left).`;
	if (daysLeft <= failWithinDays) return { level: "error", message };
	if (daysLeft <= warnWithinDays) return { level: "warning", message };
	return { level: "notice", message };
}

const bases = {
	published: {
		label: "Published PoYo price basis",
		feeds: "the published rates",
		// An unreadable or oversized published file counts as missing.
		unreadableIsAbsent: true,
		// Review quotes no derived rate from an unpaired basis, so a published gap fails the run.
		absent: (label: string): FreshnessCheck => ({
			level: "error",
			message: `${label} is missing or invalid.`,
		}),
		mismatch: "error",
		remedy: "",
	},
	bundled: {
		label: "Bundled PoYo price basis on main",
		feeds: "the bundled rates",
		unreadableIsAbsent: false,
		// Until a re-bundle adds the published basis, derived rows stay unknown-price.
		absent: (label: string): FreshnessCheck => ({
			level: "warning",
			message: `${label} is absent. Derived rows stay unknown-price until a re-bundle adds it.`,
		}),
		mismatch: "warning",
		remedy: " Derived rows stay unknown-price until a re-bundle pairs them.",
	},
} as const;

/** Check that a basis pairs with the feed beside it: the same revision and body digest. */
async function checkBasis(
	which: keyof typeof bases,
	feedJson: unknown,
	path: string,
): Promise<FreshnessCheck> {
	const { label, feeds, unreadableIsAbsent, absent, mismatch, remedy } = bases[which];
	const json = await readJson(path, poyoBasisByteLimit);
	if (json === undefined || (unreadableIsAbsent && json === null)) return absent(label);
	const basis = decodePoyoBasis(json);
	const feed = decodePoyoPricingFeed(feedJson);
	if (!basis || !feed || !poyoBasisPairs(feed, basis)) {
		return { level: mismatch, message: `${label} does not pair with ${feeds}.${remedy}` };
	}
	return {
		level: "notice",
		message: `${label} pairs with revision ${feed.revision.slice(0, 12)}.`,
	};
}

/** A fresh best-effort feed can still omit Standard or carry legacy request rates. */
function checkStandardRates(label: string, value: unknown): FreshnessCheck {
	const model = "gemini-nano-banana-3";
	const feed = decodeToapisPricingFeed(value);
	const guide = feed?.models[model];
	const tiers = feed ? toapisModelRates(feed, model).map(({ tier }) => tier) : [];
	const resolutions = ["1K", "2K", "4K", "8K"];
	const complete =
		guide?.source === model &&
		guide.unit === "request" &&
		guide.references?.covered === 14 &&
		guide.references.usdEach === undefined &&
		tiers.length === resolutions.length &&
		resolutions.every((resolution) =>
			tiers.some(
				(tier) =>
					Object.keys(tier).length === 2 &&
					tier.resolution === resolution &&
					tier.basis === "delivered",
			),
		);
	return {
		level: complete ? "notice" : "error",
		message: `${label} ${complete ? "include" : "must include"} all four Nano Banana 3 Standard per-delivered-image tiers and 14 covered references without a surcharge.`,
	};
}

/** Check every requested feed before deciding the combined result. */
export async function checkPricingFreshness(
	options: FreshnessOptions,
	nowMs: number,
): Promise<FreshnessCheck[]> {
	const checks: FreshnessCheck[] = [];
	const check = async (feed: Feed, path: string, value?: unknown) => {
		const json = value === undefined ? await readJson(path, feed.byteLimit) : value;
		checks.push(classify(feed, json === undefined ? undefined : feed.read(json), nowMs, options));
		if (options.requireNanoBanana3 && (feed === feeds.toapis || feed === feeds.bundledToapis))
			checks.push(checkStandardRates(feed.label, json));
	};
	if (options.poyo !== undefined) {
		const published = await readJson(options.poyo, feeds.poyo.byteLimit);
		await check(feeds.poyo, options.poyo, published);
		if (options.poyoBasis !== undefined)
			checks.push(await checkBasis("published", published, options.poyoBasis));
	}
	if (options.toapis !== undefined) await check(feeds.toapis, options.toapis);
	if (options.bundledPoyo !== undefined) {
		const bundled = await readJson(options.bundledPoyo, feeds.bundledPoyo.byteLimit);
		await check(feeds.bundledPoyo, options.bundledPoyo, bundled);
		if (options.bundledPoyoBasis !== undefined)
			checks.push(await checkBasis("bundled", bundled, options.bundledPoyoBasis));
	}
	if (options.bundledToapis !== undefined) await check(feeds.bundledToapis, options.bundledToapis);
	return checks;
}

function days(value: string, flag: string): number {
	if (!/^\d{1,3}$/.test(value)) throw new Error(`--${flag} requires a whole number of days.`);
	return Number(value);
}

export function readFreshnessArgs(args: string[]): FreshnessOptions {
	const { values } = parseArgs({
		args,
		strict: true,
		allowPositionals: false,
		options: {
			poyo: { type: "string" },
			toapis: { type: "string" },
			"bundled-poyo": { type: "string" },
			"bundled-toapis": { type: "string" },
			"require-nano-banana-3": { type: "boolean" },
			"poyo-basis": { type: "string" },
			"bundled-poyo-basis": { type: "string" },
			"warn-within-days": { type: "string", default: "14" },
			"fail-within-days": { type: "string", default: "7" },
		},
	});
	const options = {
		poyo: values.poyo,
		toapis: values.toapis,
		bundledPoyo: values["bundled-poyo"],
		bundledToapis: values["bundled-toapis"],
		requireNanoBanana3: values["require-nano-banana-3"],
		poyoBasis: values["poyo-basis"],
		bundledPoyoBasis: values["bundled-poyo-basis"],
		warnWithinDays: days(values["warn-within-days"], "warn-within-days"),
		failWithinDays: days(values["fail-within-days"], "fail-within-days"),
	};
	const files = [options.poyo, options.toapis, options.bundledPoyo, options.bundledToapis];
	if (!files.some(Boolean)) {
		throw new Error("Choose at least one of --poyo, --toapis, --bundled-poyo or --bundled-toapis.");
	}
	if (options.requireNanoBanana3 && (!options.toapis || !options.bundledToapis))
		throw new Error("--require-nano-banana-3 needs both --toapis and --bundled-toapis.");
	// A basis is checked only as one half of a pair.
	if (options.poyoBasis !== undefined && options.poyo === undefined)
		throw new Error("--poyo-basis needs --poyo.");
	if (options.bundledPoyoBasis !== undefined && options.bundledPoyo === undefined)
		throw new Error("--bundled-poyo-basis needs --bundled-poyo.");
	if (options.warnWithinDays < options.failWithinDays) {
		throw new Error("--warn-within-days must be at least --fail-within-days.");
	}
	return options;
}

if (import.meta.main) {
	try {
		const checks = await checkPricingFreshness(readFreshnessArgs(Bun.argv.slice(2)), Date.now());
		for (const { level, message } of checks) {
			console.log(`::${level} title=Pricing freshness::${message}`);
			if (process.env.GITHUB_STEP_SUMMARY) {
				await appendFile(process.env.GITHUB_STEP_SUMMARY, `- ${level}: ${message}\n`);
			}
		}
		if (checks.some(({ level }) => level === "error")) process.exitCode = 1;
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Pricing freshness check failed.");
		process.exitCode = 1;
	}
}
