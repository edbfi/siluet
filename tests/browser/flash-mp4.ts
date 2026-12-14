import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { flashEditOperation } from "../../src/lib/shared/media-catalog/registry";
import { providerFixtureKeys } from "../fixtures/provider-connections";
import { fixtureLayout, fixtureSamples, m1Clip, mdia, stbl, trak } from "../fixtures/video/m1-mp4";
import { budgetAnchorPath } from "../fixtures/video/m1-mp4-bounds";
import { box, setField } from "../fixtures/video/mp4-boxes";
import { connectProvider, ownerRequest } from "./owner-session";

export const flashModel = flashEditOperation.key.model;
export const flashPrompt = "Turn the afternoon into a blue-hour dusk.";

// Independent pictures on a shared 12 kHz clock. One extra media tick
// still displays as 15.000 seconds, even before an edit hides the excess.
export function timedSource(seconds: 4 | 15, offset = 0, trimmed = false) {
	const source = readFileSync(budgetAnchorPath);
	const [first, second] = fixtureSamples(source);
	const picture = first.subarray(4 + first.readUInt32BE());
	// A longer last frame keeps even the short refusal within the mean frame rate limit.
	const samples = Array.from({ length: seconds * 60 - 1 }, (_, i) => (i % 2 ? second : picture));
	const { ftyp, moov } = fixtureLayout({
		source,
		sizes: samples.map((sample) => sample.length),
		chunkCounts: [samples.length],
		fullTables: true,
	});
	const media = seconds * 12_000 + offset;
	const presented = trimmed ? 4 * 12_000 : media;
	let movie = setField(moov, "moov/mvhd", 12, 12_000);
	movie = setField(movie, "moov/mvhd", 16, presented);
	movie = setField(movie, `${trak}/tkhd`, 20, presented);
	movie = setField(movie, `${trak}/edts/elst`, 8, presented);
	movie = setField(movie, `${mdia}/mdhd`, 16, media);
	movie = setField(movie, `${stbl}/stts`, 4 + 8 * samples.length, 400 + offset);
	return Buffer.concat([ftyp, movie, box("mdat", ...samples)]);
}

export async function listFlash(page: Page, origin: string) {
	await connectProvider(page, origin, "toapis", providerFixtureKeys.restricted);
	await page.goto(`${origin}/settings/providers/toapis/models`);
	const inventory = page.waitForResponse("**/providers/inventory");
	await page.getByRole("button", { name: "Check again: video models" }).press("Enter");
	expect((await inventory).ok()).toBe(true);
}

const draft = { prompt: flashPrompt, resolution: "720p", generate_audio: true };
const accepted = {
	operationKey: flashEditOperation.key,
	count: 1,
	retryLimit: 0,
	acceptTerms: true,
	acceptUnknown: true,
};

export async function refusePublicFlash(page: Page, origin: string) {
	const session = ownerRequest(page);
	const url = "https://source-sentinel.example.com/private/take.mp4?sig=private-source";
	const data = { ...accepted, draft: { ...draft, frames: [{ role: "reference_video", url }] } };
	const review = await session.post(`${origin}/video/review`, { headers: { origin }, data });
	expect(review.status()).toBe(200);
	const terms = await review.json();
	expect(terms.access).toMatchObject({ state: "listed" });
	expect(terms.blockers).toEqual([
		"Queue requires current reviewed Flash edit evidence and offline qualification.",
	]);
	const queue = await session.post(`${origin}/video/queue`, {
		headers: { origin },
		data: { ...data, token: terms.token },
	});
	expect(queue.status()).toBe(409);
	expect(await queue.json()).toMatchObject({
		error: "stale",
		review: { blockers: terms.blockers },
	});
	for (const response of [review, queue])
		expect(await response.text()).not.toContain("private-source");
}

export async function refuseFlashStaging(page: Page, origin: string) {
	const staging = await ownerRequest(page).post(
		`${origin}/video/files/${crypto.randomUUID()}/video`,
		{
			headers: {
				origin,
				"content-type": "application/octet-stream",
				"x-siluet-stage-generation": "1",
				"x-siluet-flash-mp4": "1",
			},
			data: m1Clip(),
		},
	);
	expect(staging.status()).toBe(422);
	expect((await staging.json()).error).toContain("profile unavailable");
}

export async function flashComposer(page: Page, origin: string, width: number) {
	await page.setViewportSize({ width, height: 800 });
	await page.goto(`${origin}/video?model=toapis:${flashModel}`);
	await page.getByRole("radio", { name: /Create video|Text to video/ }).press("ArrowRight");
	await expect(page.getByRole("radio", { name: "Edit video" })).toBeChecked();
	await page.keyboard.press("Tab");
	await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toBeFocused();
	await page.keyboard.type(`  ${flashPrompt}  `);
	await page.keyboard.press("Tab");
	await expect(page.getByLabel("Attach MP4", { exact: true })).toBeFocused();
	await expect(page.getByRole("textbox", { name: "Source clip" })).toHaveCount(0);
	const tier = page.getByRole("combobox", { name: "Resolution" });
	await expect(tier.locator("option")).toHaveText(["480p", "720p"]);
	await expect(tier).toHaveValue("720p");
	await expect(page.getByLabel("Duration (seconds)")).toHaveCount(0);
	await expect(page.getByRole("group", { name: "Aspect ratio" })).toHaveCount(0);
	if (width === 320) {
		await tier.press("ArrowUp");
		await expect(tier).toHaveValue("480p");
		await page.getByText("Advanced options", { exact: true }).press("Enter");
		const soundtrack = page.getByRole("checkbox", { name: "Generate audio" });
		await expect(soundtrack).toBeChecked();
		await soundtrack.press("Space");
	}
}
