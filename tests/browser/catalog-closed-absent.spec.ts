import { rm } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { d4Acknowledgement } from "../../src/lib/shared/media-catalog/filtering";
import { jobResponses } from "../fixtures/job-responses";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

type Submitted = { model: string; input: Record<string, unknown> };

/** A built studio with Poyo.ai connected through the fixtures, on the Image Studio page. */
async function withConnectedStudio(
	page: Page,
	run: (origin: string, submitted: Submitted[]) => Promise<void>,
) {
	const directory = await createOwnerDirectory();
	const submitted: Submitted[] = [];
	const respond = jobResponses();
	const fixture = startProviderFixtures(async (request, path) => {
		if (path === "/poyo/submit" && request.method === "POST")
			submitted.push(await request.clone().json());
		return respond(request, path);
	});
	let server: Awaited<ReturnType<typeof startStudio>> | undefined;
	try {
		server = await startStudio(directory, "0", false, fixture.env);
		const { origin } = server.origin;
		const outbound: string[] = [];
		await page.route(/^https?:/, (route) => {
			if (new URL(route.request().url()).origin === origin) return route.continue();
			outbound.push(new URL(route.request().url()).hostname);
			return route.abort();
		});
		await expect.poll(server.token).not.toBe("");
		await claimOwner(page, server, crypto.randomUUID());
		const connected = await ownerRequest(page).post(`${origin}/settings/providers?/connect`, {
			headers: { origin, accept: "text/html" },
			form: { provider: "poyo", key: providerFixtureKeys.poyo },
		});
		expect(connected.ok()).toBe(true);
		await page.goto(`${origin}/image`);
		await run(origin, submitted);
		expect(outbound).toEqual([]);
	} finally {
		await server?.stop();
		await fixture.stop();
		await rm(directory, { recursive: true, force: true });
	}
}

const styleOf = (locator: Locator) =>
	locator.evaluate((node) => {
		const { color, fontSize, display, gap, alignItems } = getComputedStyle(node);
		return { color, fontSize, display, gap, alignItems };
	});

test("a closed-absent row composes its optional fields and resets, and Queue needs the acknowledgement and the consent", async ({
	page,
}) => {
	test.setTimeout(90_000);
	page.setDefaultTimeout(12_000);
	await withConnectedStudio(page, async (_origin, submitted) => {
		const model = page.getByLabel("Model", { exact: true });
		await model.selectOption("gpt-image-2.6-flare");
		const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
		await prompt.fill("A lighthouse at dusk");
		// Documented preselects, never values[0] by accident.
		await expect(page.getByLabel("Complexity", { exact: true })).toHaveValue("high");
		await expect(page.getByLabel("Moderation", { exact: true })).toHaveValue("auto");
		// output_compression is optional with its own help and no seed wording, and refused beside png.
		const compression = page.getByLabel("Output compression (optional)", { exact: true });
		await expect(compression).toBeDisabled();
		await expect(
			page.getByText(
				"Leave it empty for the model default: the upstream default compression applies.",
			),
		).toBeVisible();
		await expect(page.getByText("Leave it empty for a random seed.")).toHaveCount(0);
		await page.getByLabel("Output format", { exact: true }).selectOption("webp");
		await expect(compression).toBeEnabled();

		// A prior 2K resets to 1K when Size becomes auto, as Poyo.ai's page does; auto is never
		// disabled by a resolution, and with auto Resolution offers only 1K.
		const size = page.getByLabel("Size", { exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		await resolution.selectOption("2K");
		await expect(size.locator('option[value="auto"]')).toBeEnabled();
		await size.selectOption("auto");
		await expect(resolution).toHaveValue("1K");
		await expect(page.locator("[data-option-status]")).toHaveText(
			"Resolution changed to 1K: auto uses 1K.",
		);
		for (const tier of ["2K", "4K"])
			await expect(resolution.locator(`option[value="${tier}"]`)).toBeDisabled();
		const review = page.getByRole("region", { name: "Review request" });
		await expect(review.locator("[data-studio-billed-tier]")).toHaveText(
			"Poyo.ai bills auto at the 1K tier, whatever resolution is chosen.",
		);

		// Review asks for the acknowledgement beside the consent; the hint names what is missing.
		await review.getByRole("button", { name: "Review request" }).click();
		const acknowledgement = review.getByLabel(d4Acknowledgement("both"), { exact: true });
		const consent = review.getByLabel("I accept the unknown cost of this request.");
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		const hint = page.getByText(/^(Confirm|Ready to queue)/);
		await expect(acknowledgement).not.toBeChecked();
		await expect(queue).toBeDisabled();
		await expect(hint).toHaveText(
			"Confirm that filtering is up to Poyo.ai and the unknown cost before queuing.",
		);
		await consent.check();
		await expect(hint).toHaveText("Confirm that filtering is up to Poyo.ai before queuing.");
		await expect(queue).toBeDisabled();
		await consent.uncheck();
		await acknowledgement.check();
		await expect(hint).toHaveText("Confirm the unknown cost before queuing.");
		await expect(queue).toBeDisabled();
		// Both checkboxes take the consent's Panda styles on the built page.
		expect(await styleOf(acknowledgement.locator(".."))).toEqual(
			await styleOf(consent.locator("..")),
		);

		// A fresh Review token clears the acknowledgement, as it clears consent.
		await prompt.fill("A lighthouse at dawn");
		await review.getByRole("button", { name: "Review request" }).click();
		await expect(acknowledgement).not.toBeChecked();
		await acknowledgement.check();
		await consent.check();
		await expect(hint).toHaveText("Ready to queue.");
		await queue.click();
		await page.waitForURL(/\/jobs/);
		// One POST, without the filtering field.
		expect(submitted).toEqual([
			{
				model: "gpt-image-2.6-flare",
				input: {
					prompt: "A lighthouse at dawn",
					background: "auto",
					complexity: "high",
					moderation: "auto",
					output_format: "webp",
					quality: "high",
					resolution: "1K",
					size: "auto",
				},
			},
		]);
	});
});

test("optional enums start on Model default, and a MAI 2.7 edit states the size it follows", async ({
	page,
}) => {
	test.setTimeout(60_000);
	page.setDefaultTimeout(12_000);
	await withConnectedStudio(page, async () => {
		const model = page.getByLabel("Model", { exact: true });
		await model.selectOption("ideogram-v4.6");
		const background = page.getByLabel("Background (optional)", { exact: true });
		await expect(background).toHaveValue("");
		await expect(background.locator("option").first()).toHaveText("Model default");
		await expect(
			page.getByText("Leave it empty for the model default: the model chooses the background."),
		).toBeVisible();

		await model.selectOption("mai-image-2.7");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		const size = page.getByLabel("Size (optional)", { exact: true });
		await expect(size).toHaveValue("");
		const review = page.getByRole("region", { name: "Review request" });
		await expect(review.locator("[data-studio-default]")).toHaveText(
			"Size left out: the output follows the aspect ratio of the first reference image at about 1 megapixel.",
		);
		await size.selectOption("16:9");
		await expect(review.locator("[data-studio-default]")).toHaveCount(0);
		// MAI 2.6 edits drop size and resolution: "Ignored when image_urls is provided".
		await model.selectOption("mai-image-2.6");
		await page.getByLabel("Operation", { exact: true }).selectOption("reference-image-edit");
		await expect(page.getByLabel("Size", { exact: true })).toHaveCount(0);
		await expect(page.getByLabel("Resolution", { exact: true })).toHaveCount(0);
		// A single-reference Ideogram edit keeps one reference slot.
		await model.selectOption("ideogram-v4.6-edit");
		await expect(page.getByText(/Queue supports\s+1\s+reference/)).toBeVisible();
	});
});
