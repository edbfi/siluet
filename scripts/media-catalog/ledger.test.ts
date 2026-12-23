import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import ledger from "../../docs/media-catalog.v1.json";
import { referenceCap } from "../../src/lib/shared/image-studio/references";
import {
	reviewBatchCounts,
	reviewRetryLimits,
} from "../../src/lib/shared/image-studio/review-price";
import { derivedVerifiedOperations } from "../../src/lib/shared/media-catalog/derived-verified";
import { d4States } from "../../src/lib/shared/media-catalog/filtering";
import {
	h3MaxOperation,
	releasedModels,
	releasedOperations,
	releasedVideoOperations,
	resolveOperationKey,
	seedanceEditOperation,
	seedanceKeyframeOperations,
	seedanceOperation,
	seedanceOperations,
} from "../../src/lib/shared/media-catalog/registry";
import { assignment, p3 } from "./assignment";
import { catalogCoverage, expandKeys, primaryRoute } from "./coverage";

const { poyo, toapis } = ledger.providers;
const providers = ["poyo", "toapis"] as const;

test("the frozen discovery scope accounts for snapshot, regional and documentation-only IDs", () => {
	expect(ledger.defaults).toEqual({
		keyAccess: "unknown",
		optionContract: "unknown-until-reviewed",
		d4: "unknown",
		support: "inventory",
	});
	expect(ledger.version).toBe(1);
	expect(ledger.observedOn).toBe("2026-11-22");
	expect(ledger.supportProfiles["seedream-edit"].queue).toContain(
		`1–${referenceCap} ordered public HTTP(S) image URLs`,
	);
	expect(ledger.supportProfiles["seedream-edit"].queue).toContain(
		"or 1–10 ordered references mixing public URLs and local JPEG or PNG files via provider upload, cleaned unless cleaning is off, one request, zero retries",
	);
	expect(poyo.sources.uploadStream).toBe(
		"https://docs.poyo.ai/api-manual/file-series/upload-stream",
	);
	for (const profile of ["seedream-generate", "seedream-edit"] as const) {
		const queue = ledger.supportProfiles[profile].queue;
		expect(queue).toContain(`1–${reviewBatchCounts.at(-1)} requests`);
		expect(queue).toContain(`0–${reviewRetryLimits.at(-1)} authorized retries per request`);
	}
	expect(ledger.supportBaselineCommit).toBe("3a2432bd896c74cc6f76ff02bb2a16df5addc3b4");
	const discovery = poyo.discovery;
	expect(poyo.sources.catalog).toContain(discovery.snapshot.revision);
	expect(discovery.snapshot.sha256).toBe(
		"047873bdbf987b9389bf57bdc62b45b9c329c1d4c30fc60cbf10cf2daf545936",
	);
	expect(
		poyo.rows
			.filter((row) => !row.catalogCategory)
			.flatMap((row) => row.ids)
			.sort(),
	).toEqual([...discovery.docsOnlyIds].sort());
	const listed = poyo.rows.filter((row) => row.catalogCategory).flatMap((row) => row.ids);
	expect(new Set(listed).size).toBe(listed.length);
	expect(
		listed.length +
			Object.values(discovery.excludedCatalogRowsByCategory).reduce((a, b) => a + b, 0),
	).toBe(discovery.snapshot.rows);

	const listings = toapis.listings.flatMap((group) => group.ids.map((id) => ({ ...group, id })));
	expect(listings.map((row) => row.id).sort()).toEqual(
		[...new Set(toapis.rows.flatMap((row) => row.ids))].sort(),
	);
	for (const section of ["image", "video", "text"] as const) {
		const snapshot = toapis.discovery.snapshot;
		expect(listings.filter((row) => row.snapshotSection === section)).toHaveLength(
			section === "text" ? snapshot.textRowsWithImageTag : snapshot[`${section}Rows`],
		);
	}
	for (const region of ["cn", "global"] as const) {
		for (const media of ["image", "video"] as const) {
			expect(
				listings.filter((row) => row.regions?.includes(region) && row.guideMedia === media),
			).toHaveLength(toapis.discovery.current[`${media}Ids`][region]);
		}
	}
});

test.each(providers)(
	"%s provenance resolves and exact ID spelling matches the audited inventory",
	(provider) => {
		const catalog = ledger.providers[provider];
		const ids = [...new Set(catalog.rows.flatMap((row) => row.ids))].sort();
		// Counts alone miss a case change or one ID silently replacing another.
		expect(createHash("sha256").update(JSON.stringify(ids)).digest("hex")).toBe(
			provider === "poyo"
				? "e2e42aefa4840de14ee67fee424c7a9c836818e4de87403b5ae3d9619e9dcc01"
				: "b7fa076fb2787420d49eb6690306d4c830daee2b5f34734293316d6051ae91bf",
		);
		const sources = [
			...catalog.lifecycleSources,
			catalog.discovery.snapshot.source,
			...catalog.rows.flatMap((row) => row.sources),
			...(provider === "poyo"
				? [
						poyo.discovery.index,
						poyo.discovery.catalogDocs,
						...poyo.outOfScope.map((row) => row.source),
						...poyo.history.flatMap((row) => row.sources),
					]
				: [
						toapis.discovery.modelDocsIndex,
						toapis.discovery.earlierGuide.source,
						toapis.discovery.keyContract,
						...toapis.discovery.snapshot.sameRows,
						...toapis.discovery.current.sources,
						...toapis.outOfScope.map((row) => row.source),
					]),
		];
		expect(poyo.discovery.keyContract).toBeNull();
		for (const source of sources) expect(Object.hasOwn(catalog.sources, source)).toBe(true);
		const hosts =
			provider === "poyo"
				? ["docs.poyo.ai", "raw.githubusercontent.com", "poyo.ai"]
				: ["toapis.com", "toapis.cn", "docs.toapis.com", "docs.toapis.cn"];
		for (const source of Object.values(catalog.sources)) {
			const url = new URL(source);
			expect(url.protocol).toBe("https:");
			expect(hosts).toContain(url.hostname);
		}
	},
);

test("aliases name exact discovered provider IDs and each member belongs to one model group", () => {
	const members = new Map<string, string>();
	const modelGroups = new Set<string>();
	for (const family of ledger.families) {
		for (const model of family.models) {
			expect(modelGroups.has(model.id)).toBe(false);
			modelGroups.add(model.id);
			for (const provider of providers) {
				const ids = new Set(ledger.providers[provider].rows.flatMap((row) => row.ids));
				for (const member of model[provider]) {
					expect(ids.has(member)).toBe(true);
					const alias = `${provider}:${member}`;
					expect(members.has(alias)).toBe(false);
					members.set(alias, `${family.id}/${model.id}`);
				}
			}
		}
	}
	expect(Object.fromEntries(members)).toEqual({
		"poyo:z-image": "z-image/z-image",
		"poyo:seedream-5.5": "seedream/seedream-5.5",
		"poyo:seedream-5.5-layerize": "seedream/seedream-5.5",
		"toapis:doubao-seedream-5-5": "seedream/seedream-5.5",
		"poyo:qwen-image-3": "qwen/qwen-image-3.0",
		"toapis:qwen-image-3.0": "qwen/qwen-image-3.0",
		"poyo:qwen-image-3-pro": "qwen/qwen-image-3.0-pro",
		"toapis:qwen-image-3.0-pro": "qwen/qwen-image-3.0-pro",
		"poyo:seedance-2.5": "seedance/seedance-2.5",
		"toapis:seedance-2-5": "seedance/seedance-2.5",
		"poyo:h3-max": "hailuo/h3-max",
		"toapis:MiniMax-H3-Max": "hailuo/h3-max",
	});
	for (const released of releasedModels) {
		const family = ledger.families.find((family) => family.label === released.family);
		const model = family?.models.find((model) => model.id === released.id);
		expect(model?.label).toBe(released.label);
		for (const { key, modelId } of releasedOperations) {
			if (modelId === released.id) expect(model?.[key.provider]).toContain(key.model);
		}
	}
});

test.each(providers)("%s documents each route, alias and operation once", (provider) => {
	const keys = new Set<string>();
	for (const row of ledger.providers[provider].rows) {
		expect(row.sources.length).toBeGreaterThan(0);
		expect(row.ids.length).toBeGreaterThan(0);
		for (const id of row.ids) expect(id).toMatch(/^\S+$/);
		expect(d4States).toContain((row.d4 ?? ledger.defaults.d4) as (typeof d4States)[number]);
		// catalogD4 survives only as the contradicting source beside a contradiction.
		if ("catalogD4" in row) expect([row.catalogD4, row.d4]).toEqual(["conflict", "contradiction"]);
		if (row.contract !== "documented") {
			expect(["advertised", "unresolved"]).toContain(row.contract);
			expect(row.route).toBeNull();
			expect(row.operations).toBeEmpty();
			expect(row.gaps?.length || row.variant).toBeTruthy();
			expect(row.support).toBeUndefined();
			continue;
		}
		expect(row.route).not.toBeNull();
		expect(row.operations.length).toBeGreaterThan(0);
		for (const [operation, rule] of Object.entries(row.requires ?? {})) {
			expect(row.operations).toContain(operation);
			expect(rule.kind).toBeTruthy();
			expect(typeof rule.upstreamOperationInScope).toBe("boolean");
		}
		const route = primaryRoute(row);
		expect(route).toMatch(/^POST \/\S+$/);
		// An alias is the same contract on another path: checked, never counted as a key.
		for (const alias of ("aliases" in row && row.aliases) || []) {
			expect(alias).toMatch(/^POST \/\S+$/);
			expect(alias).not.toBe(route);
		}
		for (const id of row.ids) {
			for (const operation of row.operations) {
				const key = JSON.stringify([provider, id, route, operation]);
				expect(keys.has(key)).toBe(false);
				keys.add(key);
			}
		}
	}
	const expanded = expandKeys().filter((key) => key.provider === provider);
	expect(expanded).toHaveLength(keys.size);
	// The ToAPIs ledger adds HappyWan and HappyWan Prime's seven keys each and both Nano Banana 3
	// pages' six, with the Official edition's direct upscaling (336 before), and the Official
	// edition's layered SVG generation since 2026-12-10. Poyo.ai's Flux 3.1 IDs add one key each
	// that day (350 before). The Standard re-pin adds five ToAPIs operations on 2026-12-12.
	// Seedream Lite and Pro Global add three each, both Muse IDs two each and MAGI-2 four.
	expect(keys.size).toBe(provider === "poyo" ? 399 : 424);
});

test("ToAPIs lists Flash Global without inheriting Flash and closes MAGI-2's request fields", () => {
	const flash = "seedance-2-5-flash-global";
	expect(toapis.rows.find((row) => row.ids.includes(flash))).toMatchObject({
		contract: "unresolved",
		route: null,
		operations: [],
		sources: ["snapshot", "seedance-2-5-flash"],
	});
	expect(toapis.rows.find((row) => row.ids.includes("magi-2"))?.d4).toBe("closed-absent");
});

test("G11c assigns and promotes only the four reviewed multimodal keys", () => {
	const key = {
		provider: "toapis",
		model: "seedance-2-mini",
		route: "POST /v1/videos/generations",
		operation: "multimodal-reference-to-video",
	} as const;
	const multimodal = expandKeys().filter(
		(entry) => entry.operation === key.operation && !entry.route.startsWith("POST /v1/dashscope/"),
	);
	const verified = [
		{ ...key, verified: true },
		{ ...key, model: "happywan", verified: true },
	];
	expect(multimodal.filter((entry) => assignment(entry) === "G11c")).toEqual(
		expect.arrayContaining([
			...verified,
			{ ...key, model: "happywan-prime", verified: false },
			{ ...key, model: "seedance-2.5-ext", verified: false },
		]),
	);
	expect(multimodal.filter((entry) => entry.verified)).toEqual(expect.arrayContaining(verified));
	expect(multimodal.filter((entry) => entry.verified)).toHaveLength(2);
	expect(
		multimodal.filter((entry) => assignment(entry) === p3("video or audio references")),
	).toHaveLength(multimodal.length - 4);
	expect(assignment({ ...key, model: "seedance-2-mini-global" })).toBe(
		p3("video or audio references"),
	);
	expect(assignment({ ...key, route: "POST /v1/videos" })).toBe(
		p3("ToAPIs /v1/videos envelope, remix and extend"),
	);
});

test.each(providers)(
	"%s reconciles its shipped media operations and partial option coverage",
	(provider) => {
		const shipped = [];
		for (const row of ledger.providers[provider].rows) {
			for (const [operation, profile] of Object.entries(row.support ?? {})) {
				expect(row.operations).toContain(operation);
				// mai-image-2.7 (G6) and minimax-h3-image's edit (G6b) are verified closed-absent,
				// after the D4 acknowledgement, and wan2.5-text-to-video open-absent, with its D4
				// disclosure (G7), as are seedance-2-ext (G11a admission review), happyhorse-1.1 (rule 3)
				// and kling-v3 (rule 6).
				expect(row.d4).toBe(
					(provider === "toapis" && row.ids.includes("magi-2")) ||
						(provider === "poyo" &&
							[
								"happywan",
								"mai-image-2.7",
								"recraft-v4.1",
								"minimax-h3-image",
								"ideogram-v4.6-edit",
								"bria-rmbg-3.0",
								"kling-4.0-image",
								"kling-4.0",
							].some((id) => row.ids.includes(id)))
						? "closed-absent"
						: row.ids.includes("wan2.5-text-to-video") ||
								row.ids.includes("kling-3.0/standard") ||
								(provider === "toapis" &&
									[
										"minimax-h3-image",
										"seedance-2-ext",
										"seedance-2.5-ext",
										"happyhorse-1.1",
										"kling-v3",
										"kling-v3-omni",
										"kling-4.0-flash",
										"viduq3-pro",
										"wan2.6",
										"MiniMax-Hailuo-02",
										"qwen-image-3.0",
										"gemini-3.1-flash-image-official",
										"gemini-omni-flash-preview-official",
										"gemini-omni-1.1-flash-preview-official",
									].some((id) => row.ids.includes(id)))
							? "open-absent"
							: "declared",
				);
				expect("catalogD4" in row).toBe(false);
				const support = ledger.supportProfiles[profile as keyof typeof ledger.supportProfiles];
				expect(support.review).toBeTruthy();
				expect(support.queue).toBeTruthy();
				expect(support.optionCoverage).toBe("partial");
				for (const model of row.ids) {
					shipped.push({
						key: { provider, model, route: row.route, operation },
						profile,
						evidence:
							row.d4 === "closed-absent"
								? { d4: row.d4, closedBy: provider === "toapis" ? "api" : "both" }
								: { d4: row.d4 },
					});
				}
			}
		}
		// Released operations keep their reviewed descriptors; a family representative verified on
		// the derived path (qwen-image-2.1 for booleans and integers) is listed beside them.
		const byKey = (a: { key: object }, b: { key: object }) =>
			JSON.stringify(a.key) < JSON.stringify(b.key) ? -1 : 1;
		expect(shipped.sort(byKey)).toEqual(
			[...releasedOperations, ...derivedVerifiedOperations]
				.filter((entry) => entry.key.provider === provider)
				.map(({ key, profile, evidence }) => ({ key, profile, evidence }))
				.sort(byKey),
		);
		expect(catalogCoverage(provider)).toEqual({
			// Poyo.ai's four Flux 3.1 IDs and their four keys joined on 2026-12-10.
			// 0460d4a adds six IDs and 18 keys, including one draft upgrade.
			// ToAPIs adds four IDs, two task prerequisites and 38 keys on December 18.
			discoveredIds: provider === "poyo" ? 200 : 132,
			unresolvedIds: provider === "poyo" ? 5 : 20,
			documentedOperations: provider === "poyo" ? 399 : 424,
			prerequisiteBound: provider === "poyo" ? 12 : 19,
			// G6 adds mai-image-2.7's text-to-image, verified for custom sizes, on Poyo.ai, G7
			// wan3.0-text-to-video's, verified for boolean and optional seed, and
			// wan2.5-text-to-video's, for free text, and G6b minimax-h3-image's edit, for more than
			// 10 references, and ideogram-v4.6-edit's, for second-role references.
			// G8 adds h3-max's two frame operations, verified for frames, and G8b its reference mode,
			// verified for image references. G11c adds standard Mini's image-and-audio key on ToAPIs,
			// and the G11a admission review seedance-2-ext's text key, and the Wan 3.0 amendment
			// wan3.0-video's, and rule 3 grok-video-1.5's and happyhorse-1.1's, and batch 2 kling-v3's.
			// M6 adds Qwen Image 3.0's local still WebP edit on ToAPIs.
			// Its text-to-image operation qualifies ToAPIs image free text.
			// Wan 3.0 adds two verified Standard frame operations. Hailuo 02 verifies duration and tier. HappyWan Standard adds four modes.
			// HappyHorse adds ToAPIs image references and a starting frame. MiniMax-H3, Kling v3 and Vidu Q3 Pro verify both frame modes.
			// G6 verifies Recraft Standard colors.
			// Poyo.ai HappyWan Standard verifies text generation and image and audio references.
			// Gemini 3.1 Flash Official qualifies ToAPIs image numbers.
			// Vidu Q3 Pro also verifies the text metadata controls.
			// Kling 4.0 verifies starting frames and subjects with reference images. Kling 3.0 Standard
			// verifies named subjects on paired frames.
			// Seedance 2.5 Flash, Seedance 2 Standard, Hailuo 02, Grok 1.5 and Kling v3 Omni verify paired frames on ToAPIs.
			// Gemini Omni 1.1 Official verifies image mode. Grok 1.5 verifies image references.
			// Kling 4.0 Flash and Wan 2.6 verify their public starting frames.
			review: provider === "poyo" ? 25 : 52,
			queue: provider === "poyo" ? 25 : 52,
			partialOptions: provider === "poyo" ? 25 : 52,
			addedSinceBaseline: provider === "poyo" ? 23 : 50,
		});
	},
);

test("Seedance keyframe keys resolve after text-to-video on ToAPIs only", () => {
	expect(releasedVideoOperations[0]).toBe(seedanceOperation);
	expect(
		seedanceKeyframeOperations.map(({ key, mode, label, roles }) => [key, mode, label, roles]),
	).toEqual([
		[
			{ ...seedanceOperation.key, operation: "first-frame-to-video" },
			"animate",
			"Animate a still",
			["first_frame"],
		],
		[
			{ ...seedanceOperation.key, operation: "first-and-last-frame-to-video" },
			"interpolate",
			"First and last frame",
			["first_frame", "last_frame"],
		],
	]);
	for (const operation of seedanceKeyframeOperations) {
		expect(resolveOperationKey(operation.key)).toBe(operation);
		expect(resolveOperationKey({ ...operation.key, provider: "poyo" })).toBeUndefined();
		expect(resolveOperationKey({ ...operation.key, model: "seedance-2.5" })).toBeUndefined();
		const profile = ledger.supportProfiles[operation.profile];
		expect(profile.addedSinceBaseline).toBe(true);
	}
});

test("Seedance source-video edit resolves after the keyframes on ToAPIs only", () => {
	expect(releasedVideoOperations[0]).toBe(seedanceOperation);
	expect(seedanceOperations.map(({ profile }) => profile)).toEqual([
		"seedance-generate",
		"seedance-animate",
		"seedance-interpolate",
		"seedance-edit",
	]);
	const { key, mode, label, roles, profile } = seedanceEditOperation;
	expect([key, mode, label, roles]).toEqual([
		{ ...seedanceOperation.key, operation: "video-edit" },
		"edit",
		"Edit video",
		["reference_video"],
	]);
	expect(resolveOperationKey(key)).toBe(seedanceEditOperation);
	expect(resolveOperationKey({ ...key, provider: "poyo" })).toBeUndefined();
	expect(resolveOperationKey({ ...key, model: "seedance-2.5" })).toBeUndefined();
	expect(ledger.supportProfiles[profile]).toMatchObject({
		addedSinceBaseline: true,
		optionCoverage: "partial",
	});
	const poyoRow = poyo.rows.find((row) => row.ids.includes("seedance-2.5"));
	expect(Object.values(poyoRow?.support ?? {})).not.toContain(profile);
});

test("H3 key never resolves to ToAPIs", () => {
	expect(resolveOperationKey(h3MaxOperation.key)).toBe(h3MaxOperation);
	const toapisRow = toapis.rows.find((row) => row.ids.includes("MiniMax-H3-Max"));
	expect(toapisRow).toBeDefined();
	for (const key of [
		{ ...h3MaxOperation.key, provider: "toapis" },
		{ ...h3MaxOperation.key, provider: "toapis", model: "MiniMax-H3-Max" },
		...(toapisRow?.operations ?? []).map((operation) => ({
			provider: "toapis",
			model: "MiniMax-H3-Max",
			route: toapisRow?.route,
			operation,
		})),
	])
		expect(resolveOperationKey(key)).toBeUndefined();
	expect(toapisRow && "support" in toapisRow).toBe(false);
	const poyoRow = poyo.rows.find((row) => row.ids.includes("h3-max"));
	// G8: its frame operations are verified on the derived path beside the shipped text.
	expect(poyoRow?.support).toEqual({
		"text-to-video": h3MaxOperation.profile,
		"first-frame-to-video": "h3-max-animate",
		"first-and-last-frame-to-video": "h3-max-interpolate",
		"reference-to-video": "h3-max-references",
	});
	expect(ledger.supportProfiles[h3MaxOperation.profile]).toMatchObject({
		addedSinceBaseline: true,
		optionCoverage: "partial",
	});
});
