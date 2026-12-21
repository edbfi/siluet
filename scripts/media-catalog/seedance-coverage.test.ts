import { expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import { seedanceOperations } from "../../src/lib/shared/media-catalog/registry";
import { seedance25Page } from "../../src/lib/shared/media-catalog/toapis/seedance-2-5";
import { parseVideo } from "../../src/lib/shared/video-studio/request";
import { coverage } from "./coverage";
import { toapisVideoCoverageRows } from "./toapis-video-coverage";
import { verifiedOptions } from "./verified";

const result = coverage();
const offers = verifiedOptions([]);

test("Seedance 2.5 rows bind the ledger page to each released key", () => {
	expect(ledger.providers.toapis.sources["seedance-2-5"]).toBe(seedance25Page.url);
	const rows = toapisVideoCoverageRows().filter((row) => row.model === seedance25Page.model);
	expect(rows).toMatchObject(
		seedanceOperations.map(({ key, evidence }) => ({
			route: key.route,
			operations: [key.operation],
			catalog: seedance25Page.markdownSha256,
			d4: evidence,
		})),
	);
});

test("only the four shipped Seedance 2.5 operations have typed options and retain both holds", () => {
	const standard = result.items.filter(({ model }) => model === "seedance-2-5");
	expect(new Set(standard.filter((item) => item.option).map((item) => item.operation))).toEqual(
		new Set(seedanceOperations.map(({ key }) => key.operation)),
	);
	for (const { key, mode } of seedanceOperations) {
		const own = standard.filter((item) => item.operation === key.operation);
		expect(own[0]).toMatchObject({ ...key, state: "verified" });
		expect(
			result.tag
				.filter((item) => item.key?.model === key.model && item.key.operation === key.operation)
				.map((item) => item.kind),
		).toEqual(["C", "D"]);
		const fields = (wire: string) => own.filter((item) => item.option === wire);
		expect(fields("prompt")).toMatchObject([{ state: "unknown", question: 10 }]);
		expect(fields("generate_audio")).toMatchObject([{ state: "verified" }]);
		const state = mode === "edit" ? "pending" : "verified";
		expect(fields("seed")).toMatchObject([{ values: "-1–4294967295", state }]);
		expect(fields("watermark")).toMatchObject([{ values: "false, true", state }]);
		for (const pinned of ["video_operation", "disable_nsfw", "client_business_id"])
			expect(fields(pinned)).toEqual([]);
		if (mode === "edit") {
			expect(fields("duration")).toEqual([]);
			expect(fields("video_with_roles")).toMatchObject([
				{ values: "1–10", reason: "composer offers 1–1 of 1–10" },
			]);
		} else {
			expect(fields("duration")).toContainEqual(
				expect.objectContaining({ state: "verified", values: "4–30" }),
			);
			expect(fields("duration")).toContainEqual(
				expect.objectContaining({ values: "-1", state: "unknown", question: 11 }),
			);
		}
		if (mode === "generate") {
			expect(fields("tools")).toMatchObject([
				{ state: "contract-covered", values: '"web_search"', reason: "offered in full" },
			]);
			expect(fields("real_avatar_group_id")).toEqual([]);
			const cells = fields("resolution × aspect_ratio");
			const ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
			expect(cells.filter((item) => item.question === 11).map((item) => item.values)).toEqual(
				expect.arrayContaining([
					...["480p", "720p", "1080p", "4k"].map((tier) => `"${tier}" × "adaptive"`),
					'"1080p" × "21:9"',
					...ratios.map((ratio) => `"4k" × "${ratio}"`),
				]),
			);
			expect(cells.filter((item) => item.state === "pending").map((item) => item.values)).toEqual(
				ratios.slice(1).map((ratio) => `"1080p" × "${ratio}"`),
			);
		} else {
			expect(fields("tools")).toEqual([]);
			expect(fields("aspect_ratio")).toEqual([]);
			expect(fields("real_avatar_group_id")).toMatchObject([{ state: "pending" }]);
		}
	}
});

test("Seedance 2.5 offers reflect each mode and the explicit generation duration boundaries", () => {
	for (const { key, mode, roles } of seedanceOperations) {
		const text = mode === "generate";
		const edit = mode === "edit";
		const actual = offers.find((entry) => entry.key === key)?.offered;
		expect(actual).toEqual({
			prompt: { maxBytes: 4000 },
			resolution: { values: ["480p", "720p"] },
			generate_audio: { values: [false, true] },
			output_format: { values: ["mp4"] },
			return_last_frame: { values: [false] },
			...(!edit && {
				duration: { minimum: 4, maximum: 30 },
				seed: { minimum: -1, maximum: 4_294_967_295 },
				watermark: { values: [false, true] },
			}),
			...(text && {
				tools: { values: ["web_search"] },
				aspect_ratio: { values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
			}),
			...(edit && { video_with_roles: { minimum: 1, maximum: 1 } }),
		});
		if (edit) continue;
		const media = text
			? { aspect_ratio: "16:9" }
			: { frames: roles.map((role, i) => ({ role, url: `https://example.org/${i}.png` })) };
		for (const duration of [undefined, -1, 3, 4, 4.5, 10, 11, 30, "30", 31]) {
			const parsed = parseVideo({
				operationKey: key,
				draft: {
					prompt: "Dawn",
					resolution: "720p",
					generate_audio: false,
					...media,
					duration,
				},
				count: 1,
				retryLimit: 0,
				acceptTerms: false,
			});
			if (duration === 4 || duration === 10 || duration === 11 || duration === 30) {
				expect(parsed?.body).toMatchObject({
					duration,
					video_operation: "generate",
					aspect_ratio: text ? "16:9" : "adaptive",
				});
				expect(parsed?.disclosures.some((item) => item.includes("estimated token deposit"))).toBe(
					duration > 10,
				);
			} else expect(parsed).toBeNull();
		}
	}
});
