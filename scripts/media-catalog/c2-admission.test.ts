import { expect, test } from "bun:test";
import {
	c2AutoAdmission,
	c2Candidate,
	c2Issuers,
	c2Key,
	c2Options,
	c2Profile,
	c2Projection,
} from "../../src/lib/server/providers/poyo/c2-qualification";
import december14 from "../../src/lib/server/providers/poyo/seedance-2.5-c2.2026-12-14.json";
import december18 from "../../src/lib/server/providers/poyo/seedance-2.5-c2.2026-12-18.json";
import december19 from "../../src/lib/server/providers/poyo/seedance-2.5-c2.2026-12-19.json";
import december21 from "../../src/lib/server/providers/poyo/seedance-2.5-c2.2026-12-21.json";
import december21Examples from "../../src/lib/server/providers/poyo/seedance-2.5-c2.2026-12-21-examples.json";
import reissue from "../../src/lib/server/providers/poyo/seedance-2.5-c2.2026-12-22.json";
import check from "../../src/lib/server/providers/poyo/seedance-2.5-c2.check.json";
import { videoQueueRowFor } from "../../src/lib/server/providers/poyo/video-queue";
import {
	derivedVideoRows,
	resolveDerivedVideo,
} from "../../src/lib/server/services/queue/derived-video";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { videoQueueRowFor as composer } from "../../src/lib/shared/media-catalog/video-queue";
import { createDerivedVideoDraft } from "../../src/lib/shared/video-studio/derived-video";
import { c2AutoFixture, c2ProductionRows } from "../../tests/fixtures/video/c2-qualification";
import { type CoverageItem, contractOptions, coverage, sameKey } from "./coverage";
import { deriveRows } from "./derive";
import { committedBaseline } from "./drift";
import { sha256 } from "./project";

const refreshedPins = {
	...check.c2.pins,
	host: reissue.host.sha256,
};

test("the Runware refresh preserves prior rows for Save and issues new claims on the latest digest", () => {
	const { held, fixed } = c2ProductionRows();
	const current = derivedVideoRows.c2;
	if (!current) throw Error("Missing live C2 evidence");
	for (const issuance of [
		december14,
		december18,
		december19,
		december21,
		december21Examples,
		reissue,
	])
		expect(sha256(canonicalJson(check))).toBe(issuance.canonicalCheckSha256);
	const retired = [
		{ host: check.c2.pins.host, digest: check.admissionRowSha256 },
		{ host: december14.host.sha256, digest: december14.admissionRowSha256 },
		{ host: december18.host.sha256, digest: december18.admissionRowSha256 },
		{ host: december19.host.sha256, digest: december19.admissionRowSha256 },
		{ host: december21.host.sha256, digest: december21.admissionRowSha256 },
		{ host: december21Examples.host.sha256, digest: december21Examples.admissionRowSha256 },
	];
	for (const { host, digest } of retired) {
		const pins = { ...check.c2.pins, host };
		expect(c2Candidate(held, pins)).toEqual({ ...fixed, contract: digest });
		expect(c2Projection(held, { ...current, pins })).toBe(held);
	}
	const issuer = (digest: string) => ({ digest, profile: c2Profile }) as const;
	const refreshed = issuer(reissue.admissionRowSha256);
	expect(fixed.contract).toBe(refreshed.digest);
	expect(c2Issuers).toEqual([
		...retired.map(({ digest }) => issuer(digest)),
		refreshed,
		c2AutoAdmission,
	]);
	expect(current.issuers).toEqual([c2AutoAdmission, refreshed]);
});

test("the shipped C2 default and Queue use the exact sampled body and regenerated admission digest", () => {
	const row = videoQueueRowFor(c2Key);
	const client = composer(c2Key);
	if (!client || !row) throw Error("Missing C2 row");
	const draft = createDerivedVideoDraft(client, check.request.body.input.prompt);
	expect(draft.options).toEqual(c2Options);
	const live = {
		derivedVideo: true,
		key: c2Key,
		draft,
		acknowledgeD4: false,
		acceptUnknown: false,
		token: null,
	} as const;
	const result = resolveDerivedVideo(live);
	expect(result?.scope).toBe(c2Profile);
	expect(result?.body).toEqual(check.request.body);
	expect(sha256(canonicalJson(result?.body))).toBe(check.canonicalBodySha256);
	expect(result?.row).toEqual(row);
	expect(derivedVideoRows.c2?.pins).toEqual(refreshedPins);
	expect(`${check.request.method} ${check.request.route}`).toBe(c2Key.route);
	expect(check.operation).toBe(c2Key.operation);
	expect(check.file.nclx).toEqual([1, 1, 1, 0]);
	expect(check.file.spsVuiColour).toEqual(check.file.nclx);
	const { held } = c2ProductionRows();
	expect(held.contract).toBe(check.samplingRowSha256);
	const current = derivedVideoRows.c2;
	if (!current) throw Error("Missing live C2 evidence");
	expect(c2Candidate(c2AutoFixture().held, current.pins)).toEqual(row);
	for (const source of Object.keys(current.pins)) {
		const changed = { ...current, pins: { ...current.pins, [source]: "e".repeat(64) } };
		expect(resolveDerivedVideo(live, { ...derivedVideoRows, c2: changed })).toBeNull();
		const ordinary = { ...live, draft: createDerivedVideoDraft(held, draft.prompt) };
		expect(resolveDerivedVideo(ordinary, { ...derivedVideoRows, c2: changed })).toBeNull();
		expect(
			resolveDerivedVideo(ordinary, { ...derivedVideoRows, c2: changed, row: () => held })?.row,
		).toEqual(held);
	}
	for (const changed of [
		held,
		{ ...row, contract: held.contract },
		{ ...row, fields: held.fields },
		{ ...row, save: held.save && { ...held.save, seconds: 29 } },
	])
		expect(resolveDerivedVideo(live, { ...derivedVideoRows, row: () => changed })).toBeNull();
});

test("C2 uses the drift-watched manual, status, BytePlus 1080p table and Runware Markdown", () => {
	const pages = committedBaseline().pages;
	const page = (url: string) => pages.find((entry) => entry.url === url && entry.sha256)?.sha256;
	const maker = pages.find(
		(entry) =>
			entry.url === "https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api" &&
			entry.quoted?.sections?.some((s) => s.from === "|1080p"),
	);
	expect({
		provider: page("https://docs.poyo.ai/api-manual/video-series/seedance-2.5.md"),
		status: page("https://docs.poyo.ai/api-manual/task-management/status.md"),
		maker: maker?.quoted?.sections?.find((s) => s.from === "|1080p")?.sha256,
		host: page("https://runware.ai/docs/models/bytedance-seedance-2-5.md"),
	}).toEqual(refreshedPins);
});

test("the C2 offer splits just one D11 obligation into one covered setting and 53 pending", () => {
	const rows = deriveRows();
	const entries = contractOptions(rows);
	const { held } = c2AutoFixture();
	const baseline = coverage({
		rows,
		contract: entries.map((entry) =>
			sameKey(c2Key, entry.key) ? { ...entry, cells: held.cells } : entry,
		),
	});
	const admitted = coverage({ rows, contract: entries });
	const target = (item: CoverageItem) =>
		sameKey(c2Key, item) &&
		item.option === "aspect_ratio × resolution" &&
		item.values?.startsWith('"16:9" × "1080p"');
	const pending = (item: CoverageItem) => item.option && item.state === "pending";
	expect(baseline.items.filter(target)).toMatchObject([
		{ state: "pending", values: '"16:9" × "1080p"' },
	]);
	expect(admitted.items.filter(target)).toMatchObject([
		{
			state: "pending",
			values: '"16:9" × "1080p" × (4 s with audio on or 5–30 s with audio off or on)',
		},
		{ state: "contract-covered", values: '"16:9" × "1080p" × 4 s with audio off' },
	]);
	expect(admitted.items.filter((item) => !target(item))).toEqual(
		baseline.items.filter((item) => !target(item)),
	);
	expect(admitted.items.filter(pending)).toHaveLength(baseline.items.filter(pending).length);
	expect(admitted.tag).toEqual(baseline.tag);
	expect(admitted.blocking.E).toBe(0);
	expect(
		admitted.tag.some((item) => item.kind === "D" && item.key && sameKey(c2Key, item.key)),
	).toBe(true);
});
