import { expect, test } from "bun:test";
import ledger from "../../../../../../docs/media-catalog.v1.json";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { toapisHappyWanExtension } from "./happywan-extension";
import { toapisExtensionEvidence } from "./happywan-extension-evidence";

const models = ["happywan", "happywan-prime"] as const;
const page = "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56";
const statusGuide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";

for (const model of models) {
	test(`${model} binds its own one-way extension evidence as plain JSON`, () => {
		const evidence = toapisExtensionEvidence(model);
		if (!evidence) throw Error("Missing extension evidence");
		const key = {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation: "video-extension",
		} as const;
		expect(JSON.parse(JSON.stringify(evidence))).toStrictEqual(evidence);
		expect(evidence.key).toEqual(key);
		expect(evidence.sources.generation.sha256).toBe(page);
		expect(evidence.sources.catalog.line).toBe(model === "happywan" ? 193 : 194);
		expect(evidence.omitted.dynamic_range.default).toBe("sdr");
		expect(evidence.held).toEqual({
			reference_task_type: "auto",
			output_format: "mov",
			return_last_frame: true,
			direction: "both",
			...(model === "happywan-prime" && { resolution: "4K", dynamic_range: "hdr" }),
		});
		expect(evidence.sources.status.sha256).toBe(statusGuide);
		expect(evidence.sources.catalog).toMatchObject({
			accessed: "2026-12-23",
			sha256: "d8d9ce3063377198778c00a60863c0fea6dbfc43d367d4f94ade7b33f7193111",
		});
		expect(evidence.sources.errors.sha256).toBe(
			"73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a",
		);
		for (const note of [
			evidence.countNote,
			evidence.recoveryNote,
			evidence.ratioNote,
			evidence.mediaNote,
		])
			expect(note).toMatchObject({ key, reviewed: "2026-12-18", page, statusGuide });
		expect(evidence.countNote).toMatchObject({ rule: 1, stated: false, requiredRawItems: 1 });
		expect(evidence.recoveryNote).toMatchObject({
			rule: 2,
			object: "generation.task",
			lookup: "acknowledged task ID only",
		});
		expect(evidence.fixed).toEqual({
			model,
			reference_task_type: "extend",
			ratio: "adaptive",
			output_format: "mp4",
			return_last_frame: false,
			disable_nsfw: false,
		});
		expect(evidence.resolution.values).toEqual(["480p", "720p", "1080p"]);
		expect(evidence.mediaNote).toMatchObject({
			wire: "video_with_roles",
			role: "reference_video",
			count: 1,
			documentedMax: 10,
			audioCodecs: { mp4: ["AAC", "MP3"], mov: ["AAC", "MP3", "PCM"] },
		});
		expect(evidence.prompt.directions).toEqual(["before", "after"]);
		expect(evidence.duration).toMatchObject({
			type: "integer",
			min: 2,
			max: 45,
			initial: 5,
			meaning: "returned clip",
			held: [-1],
		});
		expect(evidence.save).toEqual({ seconds: 45, basis: "provider" });
		expect(evidence.qualification).toEqual({
			representative: { ...key, model: "happywan" },
			role: model === "happywan" ? "representative" : "mechanical",
			status: "pending",
			individuallyTested: false,
		});
	});

	test(`${model} requires a unique matching generation pin`, () => {
		const other = models.find((id) => id !== model);
		const entry = inventory.text.find((row) => row.model === model);
		if (!entry?.sha256 || !other) throw Error("Missing inventory fixture");
		const original = inventory.text;
		try {
			const rest = original.filter((row) => row !== entry);
			for (const replacement of [
				[],
				[entry, entry],
				[{ ...entry, source: "https://example.com/generation" }],
				[{ ...entry, sha256: statusGuide }],
				[{ ...entry, accessed: "" }],
				[{ ...entry, disposition: "pending" }],
			]) {
				inventory.text = [...rest, ...replacement];
				expect(toapisExtensionEvidence(model)).toBeNull();
				expect(toapisExtensionEvidence(other)).not.toBeNull();
			}
			inventory.text = [...rest, { ...entry, model: other }];
			for (const id of models) expect(toapisExtensionEvidence(id)).toBeNull();
		} finally {
			inventory.text = original;
		}
	});
}

test("the previous catalog cannot authorize a new extension", () => {
	const catalog = sources.pages.catalog;
	const original = { ...catalog };
	try {
		Object.assign(catalog, {
			accessed: "2026-12-19",
			sha256: "943039cf7ec7a37211bf6dfc71f4e5b2a38ce6219d4529abfd68cede60f7d318",
		});
		for (const model of models) expect(toapisExtensionEvidence(model)).toBeNull();
	} finally {
		Object.assign(catalog, original);
	}
});

test("the watched catalog URL must still identify the reviewed catalog", () => {
	const source = ledger.providers.toapis.sources;
	const original = source.snapshot;
	try {
		source.snapshot = "https://docs.toapis.com/docs/en/api-reference/other";
		for (const model of models) expect(toapisExtensionEvidence(model)).toBeNull();
	} finally {
		source.snapshot = original;
	}
});

test("a redirect on the shared generation page replaces the watched document", () => {
	const original = inventory.text;
	const redirect = { status: 308, location: "/docs/en/api-reference/videos/other/generation.md" };
	try {
		// Simulate malformed inventory retaining both the digest and a redirect.
		Object.assign(inventory, {
			text: original.map((row) =>
				models.some((id) => row.model === id) ? { ...row, redirect } : row,
			),
		});
		for (const model of models) expect(toapisExtensionEvidence(model)).toBeNull();
	} finally {
		inventory.text = original;
	}
});

test("missing, changed or crossed shared guide pins invalidate both editions", () => {
	for (const guide of [sources.pages.catalog, videoStatusGuide, errorGuide]) {
		const original = { ...guide };
		try {
			for (const sha256 of [undefined, page]) {
				Object.assign(guide, { sha256 });
				for (const model of models) expect(toapisExtensionEvidence(model)).toBeNull();
			}
			if ("url" in guide) {
				Object.assign(guide, original, { url: "https://example.com/other.md" });
				for (const model of models) expect(toapisExtensionEvidence(model)).toBeNull();
			}
		} finally {
			Object.assign(guide, original);
		}
	}
});

test("only exact HappyWan IDs resolve", () => {
	for (const id of [
		"",
		"HappyWan",
		"happywan ",
		"happywan-fast",
		"seedance-2-5",
		"constructor",
		"__proto__",
	])
		expect(toapisExtensionEvidence(id)).toBeNull();
});

test("ToAPIs extension sends the reviewed body without omitted fields", () => {
	for (const model of models) {
		const evidence = toapisExtensionEvidence(model);
		if (!evidence) throw Error("Missing extension evidence");
		const draft = {
			model,
			resolution: "1080p",
			duration: 5,
			prompt: "Extend Video 1 only before its first frame.\nDawn",
			url: "https://example.com/clip.mov",
			audio: false,
		} as const;
		const body = toapisHappyWanExtension(draft, false);
		expect(body).toEqual({
			...evidence.fixed,
			prompt: draft.prompt,
			resolution: evidence.resolution.initial,
			duration: evidence.duration.initial,
			audio: false,
			watermark: evidence.watermark.initial,
			video_with_roles: [{ url: draft.url, role: evidence.mediaNote.role }],
		});
		for (const field of Object.keys(evidence.omitted)) expect(body).not.toHaveProperty(field);
	}
});
