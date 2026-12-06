import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import catalog from "../../../../../docs/media-catalog.v1.json";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { toapisVideoRows } from "../../../shared/media-catalog/toapis-video-rows";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { toapisVideoQueueRowFor } from "./video-rows";
import inventory from "./video-rows-inventory.json";

test("records an admission decision and public evidence for every G11 text-to-video key", () => {
	const byDisposition: Record<string, number> = {};
	const seen = new Set<string>();
	for (const { model, disposition, source, sha256 } of inventory.text) {
		expect(seen.has(model)).toBe(false);
		seen.add(model);
		expect(source).toMatch(/^https:\/\/(docs\.)?toapis\.com\//);
		expect(sha256).toMatch(/^[a-f0-9]{64}$/);
		const row = toapisVideoQueueRowFor({
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "text-to-video",
		});
		if (disposition === "covered") {
			expect(row?.page).toEqual({ accessed: inventory.accessed, sha256 });
		} else {
			expect(row).toBeUndefined();
		}
		byDisposition[disposition] = (byDisposition[disposition] ?? 0) + 1;
	}
	const historical = catalog.providers.toapis.rows
		.filter(
			(row) =>
				row.media === "video" &&
				((row.operations as readonly string[]).includes("text-to-video") ||
					("advertisedOperations" in row &&
						row.advertisedOperations?.some((operation) => operation === "text-to-video"))),
		)
		.flatMap(({ ids }) => ids)
		.filter((model) => model !== "seedance-2-5");
	expect([...seen].sort()).toEqual([...new Set(historical)].sort());
	expect(byDisposition).toEqual({
		correlation: 26,
		"output-count": 18,
		"exact-global-contract": 4,
		covered: 1,
	});
});

test("binds the standard Mini's evidence and complete server contract", () => {
	const [composer] = toapisVideoRows;
	const row = toapisVideoQueueRowFor(composer.key);
	if (!row) throw new Error("Missing standard Mini video descriptor.");
	const { contract, ...descriptor } = row;

	expect(row.count).toBeNull();
	expect(row.fixed).toEqual({ disable_nsfw: false, return_last_frame: false });
	expect(row.formats).toEqual(["mp4"]);
	expect(row.save?.seconds).toBe(15);
	expect(contract).not.toBe(row.page?.sha256);
	expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
});

test.each([
	["first-frame-to-video", ["first_frame"]],
	["first-and-last-frame-to-video", ["first_frame", "last_frame"]],
] as const)("builds the Mini %s request with ordered frame roles", (operation, roles) => {
	const key = { ...toapisVideoRows[0].key, operation };
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing standard Mini frame descriptor.");
	const { contract, ...descriptor } = row;
	expect(contract).toBe(createHash("sha256").update(canonicalJson(descriptor)).digest("hex"));
	expect(row.save?.seconds).toBe(15);
	expect(toapisVideoQueueRowFor({ ...key, model: "seedance-2-mini-global" })).toBeUndefined();
	const options = { duration: 10, resolution: "720p", aspect_ratio: "4:3", generate_audio: false };
	const frames = roles.map(
		(_, index) => `https://frames.example.com/${index}.png?sig=signed#slice`,
	);
	const checked = validateDerivedVideoDraft(row, {
		model: key.model,
		operation,
		prompt: " A quiet pier ",
		options,
		frames,
	});
	if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
	const expected = {
		model: key.model,
		prompt: "A quiet pier",
		...options,
		disable_nsfw: false,
		return_last_frame: false,
		image_with_roles: roles.map((role, index) => ({ role, url: frames[index] })),
	};
	expect(buildToapisDerivedVideoBody(row, checked.draft)).toEqual(expected);
});
