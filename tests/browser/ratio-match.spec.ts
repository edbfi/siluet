// The output ratio follows a local reference 1 (G15) in the built image composer: matched,
// overridden, offered again with Match, and returned to the preselect for a link.
import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { signedReference } from "../fixtures/reference-edit";
import { prompt, withEditStudio } from "./edit-studio-fixture";
import { test } from "./studio-test";

/** A plain JPEG of the given size, named by it; phone-sized PNGs exceed a preparation limit. */
async function sized(width: number, height: number) {
	const buffer = await sharp({
		create: { width, height, channels: 3, background: { r: 120, g: 140, b: 160 } },
	})
		.jpeg({ quality: 80 })
		.toBuffer();
	return { name: `image-${width}x${height}.jpg`, mimeType: "image/jpeg", buffer };
}

async function openEdit(page: Page, origin: string, model: string) {
	await page.goto(`${origin}/image`);
	await page.getByLabel("Model", { exact: true }).selectOption(`poyo:${model}`);
	const operation = page.getByLabel("Operation", { exact: true });
	if (await operation.count()) await operation.selectOption("reference-image-edit");
	await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
}

async function attach(page: Page, width: number, height: number, slot = "Reference image 1") {
	const file = page.getByLabel(slot, { exact: true });
	await file.setInputFiles(await sized(width, height));
	await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 20_000 });
}

async function chooseUrl(page: Page, url: string) {
	await page.getByText("Use a URL", { exact: true }).first().press("Enter");
	const field = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 1" });
	await field.fill(url);
	await field.press("Enter");
}

const status = (page: Page) => page.locator("[data-option-status]");
const linkLine =
	"Siluet does not open links, so it cannot match reference 1's shape. Choose the size yourself.";

test("nano-banana-2-edit matches a local reference 1, keeps a chosen size, and offers Match", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "nano-banana-2-edit");
		const size = page.getByLabel("Size", { exact: true });
		await expect(size).toHaveValue("1:1");
		// An empty slot shows no link line.
		await expect(page.getByText(linkLine)).toHaveCount(0);
		await attach(page, 3000, 2000);
		await expect(size).toHaveValue("3:2");
		await expect(status(page)).toHaveText(
			"Size 3:2, the closest this model offers to reference 1 (3000 × 2000).",
		);
		// The creator's choice sticks when the file is replaced; Match offers the new closest.
		await size.selectOption("1:1");
		await expect(
			page.getByRole("button", { name: /^Use .*(closest to|which follows)/ }),
		).toHaveCount(0);
		await attach(page, 2000, 3000);
		await expect(size).toHaveValue("1:1");
		await expect(page.getByText("You chose 1:1. Reference 1 is 2000 × 3000 (2:3).")).toBeVisible();
		const match = page.getByRole("button", { name: "Use 2:3, closest to 2000 × 3000" });
		await match.press("Enter");
		await expect(size).toHaveValue("2:3");
		await expect(match).toHaveCount(0);
		await expect(page.getByText(/^You chose/)).toHaveCount(0);
		// Another file at position 1 matches again; removing it returns to the preselect.
		await attach(page, 6000, 1500);
		await expect(size).toHaveValue("21:9");
		await page.getByRole("button", { name: "Remove reference image 1" }).click();
		await expect(size).toHaveValue("1:1");
		await expect(page.getByText(linkLine)).toHaveCount(0);
		// A matched value returns to the preselect for a link, which shows the link line.
		await attach(page, 3000, 2000);
		await expect(size).toHaveValue("3:2");
		await page.getByRole("button", { name: "Remove reference image 1" }).click();
		await chooseUrl(page, signedReference);
		await expect(size).toHaveValue("1:1");
		await expect(page.getByText(linkLine)).toBeVisible();
	});
});

test("a follow row's Match names its follow value, and MAI 2.7's leaves size out", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "minimax-h3-image");
		const size = page.getByLabel("Size", { exact: true });
		await expect(size).toHaveValue("auto");
		await attach(page, 3000, 2000);
		await expect(size).toHaveValue("auto");
		await size.selectOption("1:1");
		await attach(page, 2000, 3000);
		const auto = page.getByRole("button", { name: "Use auto, which follows reference 1" });
		await auto.click();
		await expect(size).toHaveValue("auto");
		await expect(auto).toHaveCount(0);

		await openEdit(page, origin, "mai-image-2.7");
		const mai = page.getByLabel("Size (optional)", { exact: true });
		await expect(mai).toHaveValue("");
		await mai.selectOption("1:1");
		await attach(page, 2000, 3000);
		const omit = page.getByRole("button", {
			name: "Use Model default, which follows reference 1",
		});
		await omit.press("Enter");
		await expect(mai).toHaveValue("");
		await expect(omit).toHaveCount(0);
	});
});

test("gpt-image-2-edit matches at its tier: 16:9 at 4K, 3:2 once 2K is chosen, with 4K then disabled", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "gpt-image-2-edit");
		const size = page.getByLabel("Size", { exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		await expect(resolution).toHaveValue("4K");
		// A link keeps the preselect and says why.
		await chooseUrl(page, signedReference);
		await expect(size).toHaveValue("16:9");
		await expect(page.getByText(linkLine)).toBeVisible();
		await page.getByRole("button", { name: "Remove reference image 1" }).click();
		await attach(page, 3000, 2000);
		await expect(size).toHaveValue("16:9");
		await resolution.selectOption("2K");
		await expect(size).toHaveValue("3:2");
		// A re-match is announced as one: 2K does not use 3:2, reference 1 does.
		await expect(status(page)).toHaveText(
			"Size 3:2, the closest this model offers to reference 1 (3000 × 2000).",
		);
		await expect(resolution.locator("option", { hasText: "4K" })).toBeDisabled();
		// The match stays: a new file matches again at 2K.
		await attach(page, 2000, 3000);
		await expect(size).toHaveValue("2:3");
	});
});

test("a reorder that puts a link first returns to the preselect, and a file back first matches again", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "nano-banana-2-edit");
		const size = page.getByLabel("Size", { exact: true });
		await attach(page, 3000, 2000);
		await expect(size).toHaveValue("3:2");
		await page.getByText("Use a URL", { exact: true }).nth(1).press("Enter");
		const url = page.getByRole("textbox", { name: "HTTP or HTTPS URL for reference image 2" });
		await url.fill(signedReference);
		await url.press("Enter");
		// Reference 2's shape never sets it; a link moved first returns to the preselect.
		await expect(size).toHaveValue("3:2");
		await page.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
		await expect(size).toHaveValue("1:1");
		await expect(page.getByText(linkLine)).toBeVisible();
		await page.getByRole("button", { name: "Move up reference image 2" }).press("Enter");
		await expect(size).toHaveValue("3:2");
		await expect(page.getByText(linkLine)).toHaveCount(0);
		// Switching models starts over at default: a fresh row matches its own reference 1.
		await size.selectOption("16:9");
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:nano-banana-pro-edit");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("auto");
		await attach(page, 3000, 2000);
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("3:2");
	});
});

test("Custom and a typed size are the creator's: a new file keeps them and offers Match", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "flux-3-klein-edit");
		const size = page.getByLabel("Size", { exact: true });
		const custom = page.getByLabel("Custom size (WIDTHxHEIGHT)", { exact: true });
		await attach(page, 3000, 2000);
		await expect(size).toHaveValue("3:2");
		// Choosing Custom is a choice: a new file leaves it and offers Match.
		await size.selectOption("custom");
		await attach(page, 2000, 3000);
		await expect(size).toHaveValue("custom");
		await expect(
			page.getByText("You chose a custom size. Reference 1 is 2000 × 3000 (2:3)."),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Use 2:3, closest to 2000 × 3000" }),
		).toBeVisible();
		// So is a typed size, even typed over a matched value.
		await page.getByRole("button", { name: "Use 2:3, closest to 2000 × 3000" }).click();
		await expect(size).toHaveValue("2:3");
		// Match removes its own button; focus lands on the field it set, not the page body.
		await expect(size).toBeFocused();
		await custom.fill("4096x2048");
		await attach(page, 3000, 2000);
		await expect(custom).toHaveValue("4096x2048");
		await expect(
			page.getByRole("button", { name: "Use 3:2, closest to 3000 × 2000" }),
		).toBeVisible();
	});
});

test("a G6b guide never sets the shape: no match and no Match for a guide file", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "ideogram-v4.6-edit");
		const size = page.getByLabel("Size", { exact: true });
		await expect(size).toHaveValue("auto");
		await size.selectOption("1:1");
		// The guide group's first slot; the source slot stays empty.
		await attach(page, 2000, 3000, "Reference image 1");
		await expect(size).toHaveValue("1:1");
		await expect(page.getByText(/^You chose/)).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: /^Use .*(closest to|which follows)/ }),
		).toHaveCount(0);
		// A source file is reference 1, and offers Match for its own shape.
		await attach(page, 2000, 3000, "Source image");
		await expect(
			page.getByRole("button", { name: "Use auto, which follows reference 1" }),
		).toBeVisible();
	});
});

test("switching models clears the match announcement", async ({ page }) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "nano-banana-2-edit");
		await attach(page, 3000, 2000);
		await expect(status(page)).toHaveText(
			"Size 3:2, the closest this model offers to reference 1 (3000 × 2000).",
		);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:nano-banana-pro-edit");
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("auto");
		await expect(status(page)).toHaveText("");
	});
});

test("switching operation keeps keyboard focus on Operation (WCAG 3.2.2)", async ({ page }) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("poyo:gpt-image-1.5");
		const operation = page.getByLabel("Operation", { exact: true });
		await operation.focus();
		await operation.selectOption("reference-image-edit");
		await expect(operation).toHaveValue("reference-image-edit");
		await expect(operation).toBeFocused();
		await operation.selectOption("text-to-image");
		await expect(operation).toHaveValue("text-to-image");
		await expect(operation).toBeFocused();
	});
});

test("z-image keeps Provider default for a link reference, with no ratio line", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await page.goto(`${origin}/image`);
		await page.getByLabel("Model", { exact: true }).selectOption("z-image");
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		await page.getByRole("textbox", { name: "Public image URL" }).fill(signedReference);
		await page.getByRole("button", { name: "Use URL", exact: true }).click();
		await expect(page.getByLabel("Aspect ratio", { exact: true })).toHaveValue("");
		await expect(page.getByText(/Siluet does not open links/)).toHaveCount(0);
	});
});

test("a lost Queue's Retry resends its body unchanged after reference 1's shape changes", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openEdit(page, origin, "nano-banana-2-edit");
		await attach(page, 3000, 2000);
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await review.getByRole("checkbox", { name: /unknown/ }).check();
		const bodies: string[] = [];
		await page.route("**/image/file-queue", async (route) => {
			bodies.push(route.request().postData() ?? "");
			await (bodies.length === 1 ? route.abort() : route.continue());
		});
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		const retry = review.getByRole("button", { name: "Retry", exact: true });
		await expect(retry).toBeVisible();
		await attach(page, 2000, 3000);
		await expect(page.getByLabel("Size", { exact: true })).toHaveValue("2:3");
		await retry.press("Enter");
		await expect.poll(() => bodies.length).toBe(2);
		expect(bodies[1]).toBe(bodies[0]);
		expect(JSON.parse(bodies[0]).draft.options.size).toBe("3:2");
	});
});

async function openFrames(
	page: Page,
	origin: string,
	model: string,
	operation = "Animate a still",
) {
	await page.goto(`${origin}/video`);
	await page.getByLabel("Video model and provider").selectOption(model);
	await page.getByRole("radio", { name: operation }).check();
}

async function startFrame(page: Page, width: number, height: number, role = "Starting frame") {
	const remove = page.getByRole("button", { name: `Remove the ${role.toLowerCase()} file` });
	if (await remove.count()) await remove.click();
	await page.getByLabel(`${role} file`).setInputFiles(await sized(width, height));
	await expect(page.getByText("Cleaned copy ready.").first()).toBeVisible({ timeout: 20_000 });
}

const ratio = (page: Page, value: string) => page.getByRole("radio", { name: value, exact: true });
const frameStatus = (page: Page) => page.locator("[data-derived-video-fields] > [role=status]");
const frameLinkLine =
	"Siluet does not open links, so it cannot match the starting frame's shape. Choose the aspect ratio yourself.";

test("a frame row's aspect ratio follows a local starting frame, keeps a chosen one, and offers Match", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openFrames(page, origin, "wan2.7-image-to-video");
		await expect(ratio(page, "16:9")).toBeChecked();
		await startFrame(page, 2000, 3000);
		await expect(ratio(page, "3:4")).toBeChecked();
		await expect(frameStatus(page)).toHaveText(
			"Aspect ratio 3:4, the closest this model offers to the starting frame (2000 × 3000).",
		);
		// A chosen ratio sticks across a new frame; Match offers the closest by click.
		await ratio(page, "16:9").check();
		await startFrame(page, 3000, 2000);
		await expect(ratio(page, "16:9")).toBeChecked();
		await expect(
			page.getByText("You chose 16:9. The starting frame is 3000 × 2000 (3:2)."),
		).toBeVisible();
		await page.getByRole("button", { name: "Use 4:3, closest to 3000 × 2000" }).click();
		await expect(ratio(page, "4:3")).toBeChecked();
		await expect(ratio(page, "4:3")).toBeFocused();
		await expect(
			page.getByRole("button", { name: /^Use .*(closest to|which follows)/ }),
		).toHaveCount(0);
		// A link starting frame returns to the preselect, with the starting-frame line.
		await page.getByRole("button", { name: "Remove the starting frame file" }).click();
		await expect(ratio(page, "16:9")).toBeChecked();
		await page
			.getByRole("textbox", { name: "Starting frame" })
			.fill("https://frames.example.com/start.png");
		await expect(page.getByText(frameLinkLine)).toBeVisible();

		// The ending frame never sets the ratio.
		await openFrames(page, origin, "gemini-omni-1.2-flash", "First and last frame");
		await startFrame(page, 2000, 3000, "Ending frame");
		await expect(ratio(page, "16:9")).toBeChecked();
		await startFrame(page, 2000, 3000);
		await expect(ratio(page, "9:16")).toBeChecked();
	});
});

test("a follow row keeps auto, and a matched ratio re-ranks with the resolution", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openFrames(page, origin, "flux-3-max/image-to-video");
		await expect(ratio(page, "auto")).toBeChecked();
		await startFrame(page, 3000, 2000);
		await expect(ratio(page, "auto")).toBeChecked();
		await expect(page.getByText(frameLinkLine)).toHaveCount(0);
		await ratio(page, "16:9").check();
		await startFrame(page, 2000, 3000);
		const follow = page.getByRole("button", { name: "Use auto, which follows the starting frame" });
		await follow.press("Enter");
		await expect(ratio(page, "auto")).toBeChecked();

		// Seedance 2's first and last frames hold 21:9 at 1080p and offer it at 720p (Seedance 1.5
		// Pro's first frame until its retirement, 31c3c39).
		await openFrames(page, origin, "seedance-2", "First and last frame");
		const resolution = page.getByRole("combobox", { name: "Resolution" });
		await expect(resolution).toHaveValue("1080p");
		await startFrame(page, 6000, 1500);
		await expect(ratio(page, "16:9")).toBeChecked();
		await resolution.selectOption("720p");
		await expect(ratio(page, "21:9")).toBeChecked();
		await expect(frameStatus(page)).toHaveText(
			"Aspect ratio changed from 16:9 to 21:9, which this model offers with 720p.",
		);
		await resolution.selectOption("1080p");
		await expect(ratio(page, "16:9")).toBeChecked();
	});
});

for (const [model, pair] of [
	["seedance-2", false],
	["seedance-2", true],
	["seedance-2-fast", true],
	["seedance-2-mini", true],
] as const)
	test(`${model} ${pair ? "paired" : "starting"} frames start at 1:1, match a local start and use Auto only by keyboard choice`, async ({
		page,
	}) => {
		test.setTimeout(150_000);
		await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
			await openFrames(page, origin, model, pair ? "First and last frame" : "Animate a still");
			const resolution = page.getByRole("combobox", { name: "Resolution" });
			if (model === "seedance-2" && pair) {
				await expect(resolution).toHaveValue("1080p");
				await expect(ratio(page, "1:1")).toBeChecked();
				await expect(ratio(page, "auto")).toBeDisabled();
				await resolution.selectOption("720p");
			}
			await expect(resolution).toHaveValue("720p");
			await expect(ratio(page, "1:1")).toBeChecked();
			await expect(page.getByRole("group", { name: "Aspect ratio" })).toContainText("auto");
			await expect(ratio(page, "auto")).toBeEnabled();
			// A local start takes the closest ratio, and clearing it returns to the square start.
			await startFrame(page, 1600, 900);
			await expect(ratio(page, "16:9")).toBeChecked();
			await page.getByRole("button", { name: "Remove the starting frame file" }).click();
			await expect(ratio(page, "1:1")).toBeChecked();
			await startFrame(page, 1600, 900);
			await expect(ratio(page, "16:9")).toBeChecked();
			// Arrow keys move through the group to Auto.
			await ratio(page, "16:9").focus();
			for (let step = 0; step < 7 && !(await ratio(page, "auto").isChecked()); step++)
				await page.keyboard.press("ArrowLeft");
			await expect(ratio(page, "auto")).toBeChecked();
			await expect(ratio(page, "auto")).toBeFocused();
			if (model === "seedance-2" && pair) {
				// Moving through an unsupported tier must not silently restore Auto.
				await resolution.selectOption("1080p");
				await expect(ratio(page, "auto")).toBeDisabled();
				await expect(ratio(page, "1:1")).toBeChecked();
				await resolution.selectOption("720p");
				await expect(ratio(page, "1:1")).toBeChecked();
				await ratio(page, "auto").press("Space");
			}
			// Another file and tier keep the choice.
			await startFrame(page, 900, 1600);
			await resolution.selectOption("480p");
			await expect(ratio(page, "auto")).toBeChecked();
			const prepared = page.getByText("Cleaned copy ready.");
			if (pair) {
				await startFrame(page, 1200, 900, "Ending frame");
				await expect(prepared).toHaveCount(2, { timeout: 20_000 });
			}
			await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts");
			const reviewed = page.waitForRequest(
				(request) => new URL(request.url()).pathname === "/video/file-review",
			);
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			const { draft } = (await reviewed).postDataJSON() as {
				draft: { options: Record<string, unknown> };
			};
			expect(draft.options).toMatchObject({ aspect_ratio: "auto", resolution: "480p" });
			const review = page.getByRole("region", { name: "Review", exact: true });
			for (const text of [
				"Poyo.ai does not explain Auto. BytePlus and Runway also offer this model.",
				"BytePlus accepts only frames from 2:5 to 5:2. Runway adds black bars to wider or taller frames.",
				pair
					? "Starting frame 900 × 1600 px. Ending frame 1200 × 900 px."
					: "Starting frame 900 × 1600 px.",
				"is still charged but not saved.",
			])
				await expect(review.getByText(text, { exact: false })).toBeVisible();
			if (!pair) return;
			// An ending frame past the limit is refused by name before any upload.
			await startFrame(page, 2410, 600, "Ending frame");
			await expect(prepared).toHaveCount(2, { timeout: 20_000 });
			await page.getByRole("button", { name: "Review request" }).press("Enter");
			await expect(
				page.getByText("At 480p Siluet accepts an ending frame between 1:4 and 4:1.", {
					exact: false,
				}),
			).toBeVisible();
		});
	});

test("a lost frame Queue's Retry resends its body after the starting frame changes", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openFrames(page, origin, "wan2.7-image-to-video");
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts");
		await startFrame(page, 2000, 3000);
		await expect(ratio(page, "3:4")).toBeChecked();
		await page.getByRole("button", { name: "Review request" }).press("Enter");
		const review = page.getByRole("region", { name: "Review", exact: true });
		const boxes = review.getByRole("checkbox");
		await expect(boxes.first()).toBeVisible();
		for (const box of await boxes.all()) await box.check();
		const bodies: string[] = [];
		await page.route("**/video/file-queue", async (route) => {
			bodies.push(route.request().postData() ?? "");
			await (bodies.length === 1 ? route.abort() : route.continue());
		});
		await review.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		const retry = page.getByRole("button", { name: "Retry the interrupted request" });
		await expect(retry).toBeVisible();
		await startFrame(page, 3000, 2000);
		await expect(ratio(page, "4:3")).toBeChecked();
		await retry.press("Enter");
		await expect.poll(() => bodies.length).toBe(2);
		expect(bodies[1]).toBe(bodies[0]);
		expect(JSON.parse(bodies[0]).draft.options.aspect_ratio).toBe("3:4");
	});
});

test("choosing Mini’s matched frame ratio again restores the open batch before Review", async ({
	page,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openFrames(page, origin, "seedance-2-mini");
		await page.getByRole("textbox", { name: "Prompt" }).fill("A paper boat drifts");
		await startFrame(page, 600, 800);
		await expect(ratio(page, "3:4")).toBeChecked();
		const review = page.getByRole("region", { name: "Review", exact: true });
		const inspect = review.getByRole("button", { name: "Review request" });
		await inspect.click();
		const queue = review.getByRole("button", { name: "Queue 1 request" });
		await expect(queue).toBeVisible();
		for (const box of await review.getByRole("checkbox").all()) await box.check();
		await queue.click();
		await expect(review).toContainText("Adds job 2 to this batch.");
		await ratio(page, "16:9").check();
		await expect(review).toContainText("Starts a new batch.");
		await ratio(page, "3:4").check();
		await expect(review).toContainText("Adds job 2 to this batch.");
		await inspect.click();
		await expect(queue).toBeVisible();
		await expect(review).toContainText("Adds job 2 to this batch.");
	});
});

test("a chosen ratio sticks across a new frame until another model starts over", async ({
	page,
}) => {
	test.setTimeout(150_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await openFrames(page, origin, "wan2.7-image-to-video");
		await ratio(page, "1:1").check();
		await startFrame(page, 2000, 3000);
		await expect(ratio(page, "1:1")).toBeChecked();
		await page.getByLabel("Video model and provider").selectOption("seedance-2-mini");
		await page.getByRole("radio", { name: "Animate a still" }).check();
		await startFrame(page, 2000, 3000);
		await expect(ratio(page, "3:4")).toBeChecked();
	});
});

test("Poyo.ai Seedream 5.5 keeps Follow references selected for a local file", async ({ page }) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "poyo", "completed", async ({ origin }) => {
		await page.goto(`${origin}/image`);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const follow = page.getByRole("button", { name: "Follow references" });
		await expect(follow).toHaveAttribute("aria-pressed", "true");
		const file = page.getByLabel("Reference image 1", { exact: true });
		await file.setInputFiles(await sized(3024, 4032));
		await expect(file).toHaveAccessibleDescription(/Cleaned copy ready\./, { timeout: 20_000 });
		await expect(follow).toHaveAttribute("aria-pressed", "true");
		await expect(
			page.getByRole("button", { name: /^Use .*(closest to|which follows)/ }),
		).toHaveCount(0);
	});
});

test("ToAPIs Seedream 5.5 matches a local reference by keyboard and explains links", async ({
	page,
}) => {
	test.setTimeout(120_000);
	await withEditStudio(page, "toapis", "completed", async ({ origin, fixtures }) => {
		await page.goto(`${origin}/image`);
		await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
		await page.getByRole("combobox", { name: "Aspect ratio", exact: true }).selectOption("16:9");
		await page.getByLabel("Operation", { exact: true }).selectOption("edit");
		const aspectRatio = page.getByRole("combobox", { name: "Aspect ratio", exact: true });
		const resolution = page.getByLabel("Resolution", { exact: true });
		await expect(aspectRatio).toHaveValue("");
		await expect(resolution).toHaveValue("3K");
		const linkShape = page.getByText(
			"Siluet does not open links, so it cannot match reference 1's shape. Choose the aspect ratio yourself.",
			{ exact: true },
		);
		const square = "ToAPIs defaults to 2880 × 2880 (1:1) at 3K without an aspect ratio.";
		const composer = page.getByRole("region", { name: "Request", exact: true });
		const review = page.getByRole("region", { name: "Review request", exact: true });
		await expect(linkShape).toHaveCount(0);
		await expect(composer.getByText(square, { exact: true })).toBeVisible();
		await attach(page, 3024, 4032);
		await expect(page.getByText(square, { exact: true })).toHaveCount(0);
		await expect(aspectRatio).toHaveValue("3:4");
		await aspectRatio.selectOption("1:1");
		await attach(page, 3000, 2000);
		await expect(aspectRatio).toHaveValue("1:1");
		const match = page.getByRole("button", { name: "Use 3:2, closest to 3000 × 2000" });
		await match.focus();
		await page.keyboard.press("Enter");
		await expect(aspectRatio).toHaveValue("3:2");
		await expect(aspectRatio).toBeFocused();
		await expect(match).toHaveCount(0);
		await expect(resolution).toHaveValue("3K");

		await page.getByRole("button", { name: "Remove reference image 1" }).click();
		let linkReads = 0;
		await page.route(
			(url) => url.hostname === new URL(signedReference).hostname,
			(route) => {
				linkReads++;
				return route.abort();
			},
		);
		const before = fixtures.requests.length;
		await chooseUrl(page, signedReference);
		await expect(aspectRatio).toHaveValue("");
		await expect(linkShape).toBeVisible();
		await expect(composer.getByText(square, { exact: true })).toBeVisible();
		await review.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await expect(review.getByText(square, { exact: true })).toBeVisible();
		const mode = page.getByLabel("Size mode", { exact: true });
		await mode.selectOption("resolution");
		await expect(linkShape).toBeVisible();
		await expect(page.getByText(square, { exact: true })).toHaveCount(0);
		await mode.selectOption("preset");
		await expect(linkShape).toHaveCount(0);
		await expect(resolution).toHaveCount(0);
		expect(linkReads).toBe(0);
		expect(fixtures.requests).toHaveLength(before);
	});
});

test("ToAPIs Seedream 5.5 tracks exact dimensions and restricts transparent output to PNG", async ({
	page,
}) => {
	await withEditStudio(page, "toapis", "completed", async ({ origin }) => {
		await page.goto(`${origin}/image`);
		const request = page.getByRole("region", { name: "Request", exact: true });
		const preset = request.getByRole("button", { name: "4:3", exact: true });
		await preset.click();
		await expect(request.getByLabel("Size mode")).toHaveValue("pixels");
		const width = request.getByLabel("Width (px)");
		const height = request.getByLabel("Height (px)");
		await expect(width).toHaveValue("2304");
		await expect(height).toHaveValue("1728");
		await width.fill("1600");
		await expect(preset).toHaveAttribute("aria-pressed", "false");
		await height.fill("1200");
		await expect(preset).toHaveAttribute("aria-pressed", "true");
		await request.getByText("Advanced options").click();
		const format = request.getByLabel("Output format");
		await format.selectOption("jpeg");
		const background = request.getByLabel("Background");
		await background.selectOption("transparent");
		await expect(format).toHaveValue("png");
		const jpeg = format.getByRole("option", { name: "JPEG" });
		await expect(jpeg).toBeDisabled();
		await background.selectOption("auto");
		await expect(jpeg).toBeEnabled();
	});
});
