import { tabulate } from "../../src/lib/shared/media-catalog/projection-tables";

type Rate = { model: string; tier: Record<string, string>; usd: string };
type PageAge = { cacheAgeSeconds: number | null; receiptDelaySeconds: number };
export type ToapisSnapshot = {
	provider: string;
	observedAt: string;
	creditsPerUsd: string;
	conversion: PageAge;
	models: Record<
		string,
		PageAge & { source: string; unit: string; references?: { covered: number; usdEach?: string } }
	>;
	gaps: Record<string, string>;
	rates: Rate[];
};
export type ToapisFeedFixture = Omit<ToapisSnapshot, "rates"> & {
	tables: { model: string[]; tier: Record<string, string>[] };
	rows: { model: number; tier: number; usd: string }[];
};

/** A ToAPIs feed in its published form: the rows tabulated by model and tier. */
export function toapisFeed({ rates, ...rest }: ToapisSnapshot): ToapisFeedFixture {
	const { rows, tables } = tabulate(rates, { tables: ["model", "tier"] });
	return { ...rest, tables, rows } as ToapisFeedFixture;
}

const page = { cacheAgeSeconds: null, receiptDelaySeconds: 0 };
const seedream = (resolution: string, usd: string) => ({
	model: "doubao-seedream-5-5",
	tier: { resolution },
	usd,
});
const seedance = (video: boolean, resolution: string, usd: string) => ({
	model: "seedance-2-5",
	tier: { has_video_input: String(video), resolution },
	usd,
});

/** The shipped models' rates as their guides advertised them on 2026-12-04. */
export const toapisSnapshot: ToapisSnapshot = {
	provider: "toapis",
	observedAt: "2026-11-20T12:00:00Z",
	creditsPerUsd: "200",
	conversion: page,
	models: {
		"doubao-seedream-5-5": {
			source: "doubao-seedream-5-5",
			unit: "request",
			...page,
			references: { covered: 0, usdEach: "0.0064" },
		},
		"seedance-2-5": { source: "seedance-2-5", unit: "million-total-tokens", ...page },
	},
	gaps: {},
	rates: [
		seedream("1K", "0.016"),
		seedream("1.5K", "0.016"),
		seedream("2K", "0.028"),
		seedream("3K", "0.0632"),
		seedance(false, "480p", "10"),
		seedance(false, "720p", "10"),
		seedance(false, "1080p", "11"),
		seedance(false, "4k", "4.7"),
		seedance(true, "480p", "6"),
		seedance(true, "720p", "6"),
		seedance(true, "1080p", "6.571429"),
		seedance(true, "4k", "2.9"),
	],
};

export const toapisRates = toapisFeed(toapisSnapshot);
