// Elements on Kling O1 and O3 in the built app, from the keyboard: a frontal view alone, a
// second element with an uploaded view, Review's sources, one submission, Save and an offline
// reopen after a restart.
import { rm } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import {
	klingOAck,
	klingODelivery,
	klingOFiles,
	klingOImages,
	klingOPaths,
	klingOStatus,
	klingOTask,
} from "../../src/lib/server/providers/poyo/kling-o-images.fixture";
import { bundledPricingHome } from "../fixtures/derived-pricing";
import { markedFile } from "../fixtures/local-image";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { startStudio } from "./built-studio";
import { claimOwner, connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

const hosted = "https://files.poyo.ai/kling-o-upload.png?sig=hosted-sentinel";
const image = (name: string) => `https://93.184.216.34/${name}.png`;

async function link(page: Page, group: string, index: number, url: string) {
	const field = page.getByRole("group", { name: group, exact: true });
	await field.getByText("Use a URL", { exact: true }).nth(index).press("Enter");
	const input = field.getByRole("textbox", { name: /HTTP or HTTPS/ }).last();
	await input.fill(url);
	await input.press("Enter");
}

for (const { model, options, credits, source, alone } of [
	{
		model: "kling-o1-image-edit",
		options: { output_format: "png", resolution: "2K", size: "auto" },
		credits: "3.5",
		source: "Kling limits each image to 10 MB",
	},
	{
		model: "kling-o3-image-edit",
		options: { output_format: "png", resolution: "4K", size: "16:9" },
		credits: "7",
		source: "fal.ai, another host of this model, limits each image to 10 MB",
	},
	{
		model: "kling-o3-image",
		options: { output_format: "png", resolution: "4K", size: "16:9" },
		credits: "7",
		source: "fal.ai, another host of this model, limits each image to 10 MB",
		// O3 text takes elements without any ordinary image.
		alone: true,
	},
])
	test(`${model}: two elements with one uploaded view save once and reopen offline`, async ({
		page,
	}) => {
		test.setTimeout(75_000);
		const directory = await createOwnerDirectory();
		const cacheHome = await bundledPricingHome();
		const [saved] = await klingOImages();
		const posts: unknown[] = [];
		const uploads: File[] = [];
		let offline = false;
		const provider = startProviderFixtures(async (request, path) => {
			if (offline) return new Response(null, { status: 503 });
			if (path === "/poyo/upload" && request.method === "POST") {
				const file = (await request.formData()).get("file");
				if (!(file instanceof File)) return new Response(null, { status: 400 });
				uploads.push(file);
				return Response.json({
					code: 200,
					success: true,
					data: {
						file_id: "kling-o-upload",
						file_url: hosted,
						mime_type: file.type,
						file_size: file.size,
						expires_at: "2099-01-01T00:00:00",
					},
				});
			}
			if (path === "/poyo/submit" && request.method === "POST") {
				posts.push(await request.json());
				return klingOAck();
			}
			if (path === `/poyo/status/${klingOTask}`) return klingOStatus("finished", [klingOFiles[0]]);
			return path === klingOPaths[0] ? klingODelivery(saved.bytes) : null;
		});
		let studio: Awaited<ReturnType<typeof startStudio>> | undefined;
		const env = { ...provider.env, XDG_CACHE_HOME: cacheHome };
		try {
			studio = await startStudio(directory, "0", false, env);
			const { origin, port } = studio.origin;
			await claimOwner(page, studio, crypto.randomUUID());
			await connectProvider(page, origin, "poyo", providerFixtureKeys.poyo);
			await page.goto(`${origin}/image`);
			await page.setViewportSize({ width: 360, height: 760 });
			await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${model}`);
			const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
			await prompt.fill("Put @Element2 beside @Element1");
			const references = page.getByRole("group", {
				name: alone ? "Elements" : "Reference images",
				exact: true,
			});
			await expect(references).toContainText(
				alone
					? "0 of 7 elements · 0 of 28 positions"
					: "0 of 10 images and elements · 0 of 31 positions",
			);
			await expect(references).toContainText("Name one in the prompt as @Element1.");
			if (alone) {
				// A plain request is Reviewed as before, with nothing about elements.
				await page.getByRole("button", { name: "Review request" }).click();
				await expect(
					page.getByText(`Estimated ${credits} Poyo.ai credits per request`),
				).toBeVisible();
				await expect(page.locator("[data-studio-reference-limit]")).toHaveCount(0);
				await expect(page.getByText(/no extra charge for elements/)).toHaveCount(0);
				// The rules come first, then the caveat, and only one control has the short limits.
				await expect(references).toHaveAccessibleDescription(
					/^Elements are optional\..*Siluet sends the views in this order\..*Siluet infers that elements work here.*0 of 28 positions$/,
				);
				await expect(references).not.toContainText("references");
				await expect(
					references.getByRole("button", { name: "Add element", exact: true }),
				).toHaveAccessibleDescription("0 of 7 elements · 0 of 28 positions");
			} else {
				// File inputs describe themselves by the first paragraph alone.
				const file = references.locator('input[type="file"]').first();
				await expect(file).toHaveAccessibleDescription(/Queue supports 1–10 references/);
				await expect(file).not.toHaveAccessibleDescription(/Elements are optional|31 positions/);
				await link(page, "Reference images", 0, image("base"));
			}

			const add = page.getByRole("button", { name: "Add element", exact: true });
			await add.press("Enter");
			const first = page.getByRole("group", { name: "@Element1", exact: true });
			await expect(first).toContainText("Add a frontal view and up to 3 other angles");
			const pane = page.getByRole("figure");
			if (alone) {
				await expect(pane).toContainText("No view chosen");
				await expect(pane).toContainText("@Element1 frontal view");
				await expect(pane).toContainText("Choose an image to preview it here.");
			}
			// Side by side on a desktop, the element's actions keep a gap.
			await page.setViewportSize({ width: 1280, height: 800 });
			const up = await page.getByRole("button", { name: "Move element 1 up" }).boundingBox();
			const down = await page.getByRole("button", { name: "Move element 1 down" }).boundingBox();
			if (!up || !down) throw new Error("Missing element actions.");
			expect(down.y).toBe(up.y);
			expect(down.x - (up.x + up.width)).toBeGreaterThanOrEqual(8);
			await page.setViewportSize({ width: 360, height: 760 });
			const review = page.getByRole("button", { name: "Review request" });
			await expect(
				page.getByText("@Element1 needs a frontal view and up to 3 other angles.").first(),
			).toBeVisible();
			// A frontal view is enough here.
			await link(page, "@Element1", 0, image("vase"));
			await expect(page.getByText(/@Element1 needs a frontal view/)).toHaveCount(0);

			await add.press("Enter");
			// A second element without a view is named in the fields and never hides Review.
			await expect(
				page.getByText("@Element2 needs a frontal view and up to 3 other angles.").first(),
			).toBeVisible();
			await expect(page.getByText(/Queue takes public image URLs/)).toHaveCount(0);
			await expect(review).toHaveCount(1);
			await expect(page.locator('input[type="file"]').last()).not.toHaveAccessibleDescription(
				/Elements are optional|positions|Siluet infers/,
			);
			await link(page, "@Element2", 0, image("crane-side"));
			const angle = page.getByLabel("@Element2 angle 1", { exact: true });
			await angle.setInputFiles(await markedFile("png"));
			await expect(angle).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 20_000 });
			await page.getByRole("button", { name: "Move up @element2 angle 1" }).press("Enter");
			await expect(
				page.getByRole("button", { name: "Preview @element2 frontal view" }),
			).toBeVisible();
			await expect(references).toContainText(
				alone
					? "2 of 7 elements · 3 of 28 positions"
					: "3 of 10 images and elements · 4 of 31 positions",
			);
			await expect(prompt).toHaveValue("Put @Element2 beside @Element1");
			await page.getByRole("button", { name: "Move element 2 up" }).press("Enter");
			await expect(page.getByRole("button", { name: "Move element 1 down" })).toBeFocused();
			await page.keyboard.press("Enter");
			await expect(page.getByRole("button", { name: "Move element 2 up" })).toBeFocused();
			await expect(
				page.getByRole("button", { name: "Preview @element2 frontal view" }),
			).toBeVisible();
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
				360,
			);

			await review.click();
			await expect(
				page.getByText(`Estimated ${credits} Poyo.ai credits per request`),
			).toBeVisible();
			await expect(page.getByText("Poyo.ai lists no extra charge for elements.")).toBeVisible();
			await expect(page.locator("[data-studio-reference-limit]")).toContainText(
				`Siluet allows up to 7 elements, 1–4 views each${alone ? "." : ", and 10 images and elements combined."}`,
			);
			await expect(page.locator("[data-studio-reference-file-limit]")).toContainText(source);
			await expect(page.getByText(/Siluet infers that elements work here/)).toHaveCount(
				alone ? 2 : 0,
			);
			if (!alone)
				await expect(
					page.getByRole("listitem").filter({ hasText: /^\s*Reference image 1\s+\(A\)/ }),
				).toBeVisible();
			const media = page.getByRole("term").filter({ hasText: /^(Elements|Reference images)$/ });
			await expect(media).toHaveText(alone ? "Elements" : "Reference images");
			await expect(
				page.getByText(alone ? "Text to image" : "Reference-guided image edit", { exact: true }),
			).toBeVisible();
			await expect(
				page.getByText(`1 upload, then one potentially billable ${alone ? "generation" : "edit"}.`),
			).toBeVisible();
			const disclosure = page.getByRole("listitem").filter({ hasText: "one potentially billable" });
			await expect(disclosure).toContainText(
				`one potentially billable ${alone ? "generation" : "edit"}.`,
			);
			await expect(
				page.getByText(
					alone ? "The generation request is sent once." : "The edit request is sent once.",
				),
			).toBeVisible();
			// The provider disclosure of a new image never calls it an edit.
			if (alone)
				expect(
					(await page.getByRole("list").filter({ has: disclosure }).allInnerTexts()).join(" "),
				).not.toMatch(/\bedit/i);
			await page.getByRole("tab", { name: "Outgoing request" }).click();
			await expect(
				page.getByRole("tabpanel").getByText(alone ? "Generate" : "Edit", { exact: true }),
			).toBeVisible();
			await page.getByRole("tab", { name: "Review", exact: true }).click();
			expect(posts).toEqual([]);
			await page.getByRole("button", { name: "Queue 1 request" }).click();
			await viewQueuedJob(page);
			const open = page.getByRole("link", { name: /Open saved image/ });
			await expect(open).toBeVisible({ timeout: 20_000 });
			const path = await open.getAttribute("href");
			expect(uploads).toHaveLength(1);
			expect(JSON.stringify(posts)).toBe(
				JSON.stringify([
					{
						model,
						input: {
							prompt: "Put @Element2 beside @Element1",
							...options,
							...(!alone && { image_urls: [image("base")] }),
							elements: [
								{ frontal_image_url: image("vase") },
								{ frontal_image_url: hosted, reference_image_urls: [image("crane-side")] },
							],
							n: 1,
							enable_safety_checker: false,
						},
					},
				]),
			);
			await expect(page.getByText("@Image1")).toHaveCount(0);
			// The evidence sentence names the edits of another model. Nothing else on the job does.
			if (alone)
				expect(
					(await page.getByRole("main").innerText()).replaceAll(
						"Kling Image 4.0 edits with elements",
						"",
					),
				).not.toMatch(/\bedit/i);
			const job = page.url();
			await studio.stop();
			studio = undefined;
			offline = true;
			studio = await startStudio(directory, port, false, env);
			ownerRequest(page).reset();
			const traffic = provider.requests.length;
			await page.goto(job);
			await expect(page.getByText(/@Element2 frontal view/).first()).toBeVisible();
			await expect(page.getByText(/@Element1 · 1 view(?!s)/).first()).toBeVisible();
			const response = await ownerRequest(page).get(`${origin}${path}/media?download=1`);
			expect(await response.body()).toEqual(saved.bytes);
			expect(provider.requests).toHaveLength(traffic);
		} finally {
			await studio?.stop();
			await provider.stop();
			await rm(cacheHome, { recursive: true, force: true });
			await rm(directory, { recursive: true, force: true });
		}
	});
