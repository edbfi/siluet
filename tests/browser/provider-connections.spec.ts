import { randomUUID } from "node:crypto";
import { readFile, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import { jobResponses } from "../fixtures/job-responses";
import { installLegacyToapis } from "../fixtures/legacy-toapis";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import {
	providerFixtureKeys as keys,
	providerFixtureAccount,
	startProviderFixtures,
} from "../fixtures/provider-connections";
import { referencePng } from "../fixtures/reference-image";
import { startStudio } from "./built-studio";
import { connectProvider, ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";
import { test } from "./studio-test";

type Studio = Awaited<ReturnType<typeof startStudio>>;

const settingsUrl = (studio: Studio) => new URL("/settings/providers", studio.origin).href;

async function claimStudio(page: Page, studio: Studio) {
	await expect.poll(studio.token).not.toBe("");
	await page.goto(new URL("/setup", studio.origin).href);
	await page.getByLabel("Claim token").fill(studio.token());
	await page.getByLabel("Username", { exact: true }).fill("provider-owner");
	await page.getByLabel("Password", { exact: true }).fill(randomUUID());
	await page.getByRole("button", { name: "Claim studio" }).press("Enter");
	await page.getByRole("link", { name: "Skip for now" }).click();
	await page.getByRole("button", { name: "Continue to studio" }).click();
	await expect(page).toHaveURL(studio.origin.href);
}

/** A provider's card in the Providers tabs; its name is the provider and its state. */
const providerLink = (page: Page, name: "Poyo.ai" | "ToAPIs") =>
	page
		.getByRole("navigation", { name: "Providers" })
		.getByRole("link", { name: new RegExp(`^${name} `) });
/** The open provider's Connection row, which states the connection in full. */
const connection = (page: Page) => page.getByRole("region", { name: "Connection" });
const showsState = (page: Page, state: string) =>
	expect(connection(page).getByText(state, { exact: true })).toBeVisible();

async function selectProvider(page: Page, name: "Poyo.ai" | "ToAPIs") {
	const link = providerLink(page, name);
	await link.press("Enter");
	await expect(link).toHaveAttribute("aria-current", "page");
	await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
}

/** ToAPIs › Models, then back to General. */
async function toapisSection(page: Page, name: "General" | "Models") {
	const link = page
		.getByRole("navigation", { name: "ToAPIs sections" })
		.getByRole("link", { name });
	await link.press("Enter");
	await expect(link).toHaveAttribute("aria-current", "page");
}

async function submit(page: Page, button: "Connect" | "Replace key" | "Remove key", key = "") {
	if (key) await page.getByLabel("API key").fill(key);
	const post = page.waitForResponse((response) => response.request().method() === "POST");
	await page.getByRole("button", { name: button, exact: true }).press("Enter");
	const response = await post;
	expect(response.headers()["cache-control"]).toBe("no-store");
	assertRedacted(await response.text());
	await expect(page.getByLabel("API key")).toHaveValue("");
	return response.status();
}

function assertRedacted(text: string) {
	for (const secret of [...Object.values(keys), providerFixtureAccount]) {
		expect(text).not.toContain(secret);
	}
}

function postAction(
	client: Pick<APIRequestContext, "post">,
	studio: Studio,
	action: "connect" | "remove",
	provider: string,
	key = "",
	origin = studio.origin.origin,
	formProvider = provider,
) {
	return client.post(`${settingsUrl(studio)}/${provider}?/${action}`, {
		headers: { Origin: origin, Accept: "application/json", "x-sveltekit-action": "true" },
		form: { provider: formProvider, ...(key ? { key } : {}) },
		maxRedirects: 0,
	});
}

test("built Settings checks, replaces, restores and removes encrypted connections independently", async ({
	browser,
	page,
}) => {
	const directory = await createOwnerDirectory();
	const fixtures = startProviderFixtures();
	const diagnostics: string[] = [];
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixtures.env);
		const { origin } = server;
		const external: string[] = [];
		await page.route("**/*", (route) => {
			const url = new URL(route.request().url());
			if (url.origin === origin.origin) return route.continue();
			external.push(url.origin);
			return route.abort();
		});
		await claimStudio(page, server);

		const visitor = await browser.newContext();
		try {
			const denied = await visitor.request.get(`${settingsUrl(server)}/__data.json`, {
				maxRedirects: 0,
			});
			expect(denied.status()).toBe(401);
			expect((await denied.json()).location).toBe("/sign-in");
			expect(
				(await postAction(visitor.request, server, "connect", "poyo", keys.poyo)).status(),
			).toBe(401);
		} finally {
			await visitor.close();
		}
		const wrongOrigin = await postAction(
			ownerRequest(page),
			server,
			"connect",
			"poyo",
			keys.poyo,
			"http://localhost",
		);
		expect(wrongOrigin.status()).toBe(403);
		assertRedacted(await wrongOrigin.text());
		const invalidProvider = await postAction(
			ownerRequest(page),
			server,
			"connect",
			"invalid",
			keys.poyo,
		);
		expect(invalidProvider.status()).toBe(404);
		assertRedacted(await invalidProvider.text());
		// The route names the provider; a form naming another one is refused.
		const mismatched = await postAction(
			ownerRequest(page),
			server,
			"connect",
			"poyo",
			keys.toapis,
			server.origin.origin,
			"toapis",
		);
		expect(mismatched.status()).toBe(400);
		assertRedacted(await mismatched.text());
		expect(fixtures.requests).toEqual([]);

		await page.getByRole("link", { name: "Settings", exact: true }).press("Enter");
		// Nothing is connected, so Settings opens Poyo.ai.
		await expect(page).toHaveURL(`${settingsUrl(server)}/poyo`);
		await expect(page.getByRole("heading", { name: "Poyo.ai", level: 2 })).toBeVisible();
		await showsState(page, "Disconnected");
		expect(await submit(page, "Connect", keys.poyo)).toBe(200);
		await expect(page.getByRole("button", { name: "Replace key" })).toBeFocused();
		await expect(page.getByRole("status")).toHaveText("Key accepted and saved.");
		const acceptance = page.locator("time");
		await expect(acceptance).toBeVisible();
		const poyoAccepted = await acceptance.getAttribute("datetime");

		expect(await submit(page, "Replace key", keys.rejected)).toBe(422);
		await expect(page.getByRole("alert")).toHaveText("The provider rejected this key.");
		await expect(acceptance).toHaveAttribute("datetime", String(poyoAccepted));
		expect(await submit(page, "Replace key", keys.unavailable)).toBe(503);
		await expect(page.getByRole("alert")).toHaveText(
			"The provider check is unavailable. Try again later.",
		);
		await expect(acceptance).toHaveAttribute("datetime", String(poyoAccepted));
		expect(await submit(page, "Replace key", keys.poyo)).toBe(429);
		await expect(page.getByRole("alert")).toContainText("Too many checks");
		expect(fixtures.requests).toEqual([
			{ path: "/poyo/balance", method: "GET", key: keys.poyo },
			{ path: "/poyo/balance", method: "GET", key: keys.rejected },
			{ path: "/poyo/balance", method: "GET", key: keys.unavailable },
		]);

		await selectProvider(page, "ToAPIs");
		await showsState(page, "Disconnected");
		expect(await submit(page, "Connect", keys.restricted)).toBe(200);
		// Connect records the image listing it read; ToAPIs › Models shows it.
		await toapisSection(page, "Models");
		const absent = page.getByText(/^ToAPIs did not list doubao-seedream-5-5 for this key at /);
		await expect(absent).toBeVisible();
		await toapisSection(page, "General");
		expect(await submit(page, "Replace key", keys.toapis)).toBe(200);
		await toapisSection(page, "Models");
		await expect(absent).toHaveCount(0);
		await expect(
			page.getByText(/^ToAPIs listed doubao-seedream-5-5 for this key at .+ UTC\.$/),
		).toBeVisible();
		await toapisSection(page, "General");
		await showsState(page, "Connected");
		const toapisAccepted = await acceptance.getAttribute("datetime");

		const snapshot = await page.reload();
		expect(snapshot?.headers()["cache-control"]).toBe("no-store");
		assertRedacted((await snapshot?.text()) ?? "");
		assertRedacted(await page.content());
		assertRedacted(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])));
		expect(external).toEqual([]);
		await server.stop();
		diagnostics.push(server.diagnostics());
		server = undefined;
		assertRedacted((await readFile(join(directory, "studio.db"))).toString());
		server = await startStudio(directory, origin.port, false, fixtures.env);
		await page.reload();
		await expect(acceptance).toHaveAttribute("datetime", String(toapisAccepted));
		await selectProvider(page, "Poyo.ai");
		await expect(acceptance).toHaveAttribute("datetime", String(poyoAccepted));
		expect(fixtures.requests.slice(3)).toEqual([
			{ path: "/toapis/models", method: "GET", key: keys.restricted },
			{ path: "/toapis/models", method: "GET", key: keys.toapis },
		]);

		await page.setViewportSize({ width: 320, height: 720 });
		const menu = page.getByRole("button", { name: "Menu", exact: true });
		const drawer = page.getByRole("dialog");
		const closeMenu = drawer.getByRole("button", { name: "Close menu", exact: true });
		await expect(menu).toBeEnabled();
		await menu.press("Enter");
		// Ark UI moves initial focus into the drawer after it becomes visible.
		await expect(closeMenu).toBeFocused();
		await drawer.getByRole("link", { name: "Studio home" }).press("Enter");
		await expect(page.getByRole("heading", { name: "Studio home" })).toBeVisible();
		await expect(drawer).toHaveCount(0);
		await menu.press("Enter");
		await expect(closeMenu).toBeFocused();
		await drawer.getByRole("link", { name: "Settings", exact: true }).press("Enter");
		// Both are connected, so Settings opens the first, Poyo.ai.
		await expect(page.getByRole("heading", { name: "Poyo.ai", level: 2 })).toBeVisible();
		await expect(acceptance).toHaveAttribute("datetime", String(poyoAccepted));

		await server.stop();
		diagnostics.push(server.diagnostics());
		server = undefined;
		await unlink(join(directory, "provider-credentials.key"));
		server = await startStudio(directory, origin.port, false, fixtures.env);
		await page.reload();
		await expect(page.getByText("Reconnect required")).toBeVisible();
		await expect(acceptance).toHaveCount(0);
		await selectProvider(page, "ToAPIs");
		await expect(page.getByText("Reconnect required")).toBeVisible();
		expect(await submit(page, "Remove key")).toBe(200);
		await expect(page.getByRole("status")).toHaveText("Key removed.");
		await expect(page.getByRole("status")).toBeFocused();
		await showsState(page, "Disconnected");
		await selectProvider(page, "Poyo.ai");
		await expect(page.getByText("Reconnect required")).toBeVisible();
		expect(fixtures.requests).toHaveLength(5);
		expect(await submit(page, "Connect", keys.poyo)).toBe(200);
		await showsState(page, "Connected");
		expect(fixtures.requests).toHaveLength(6);
		expect(external).toEqual([]);
	} finally {
		if (server) {
			await server.stop();
			diagnostics.push(server.diagnostics());
		}
		await fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
	assertRedacted(diagnostics.join("\n"));
});

async function seedLegacyJobs(directory: string, saved: string, pending: string) {
	const db = await openInstallation(directory);
	try {
		// In the pause between polling cycles, only a manual refresh can finish a job.
		const ack = Date.now() - 400_000;
		await installLegacyToapis(db, keys.toapis, ack - 10_000);
		const quote = JSON.stringify({ status: "unknown", reason: "missing-feed", maxAttempts: 1 });
		for (const [id, task] of [
			[saved, "toapis-fixture-1"],
			[pending, "still-waiting"],
		] as const)
			await db.use((tx) =>
				tx.run(sql`INSERT INTO image_job
					(id,binding,provider,revision,quote,state,model,operation,created_at,dispatch_started_at,
						submission_recorded_at,task_id,next_read_at,poll_deadline)
					VALUES (${id},${id},'toapis',1,${quote},'waiting','doubao-seedream-5-5','text-to-image',
						${ack - 2000},${ack - 2000},${ack},${task},${ack + 300_000},${ack + 300_000})`),
			);
	} finally {
		await db.close();
	}
}

test("upgrading ToAPIs keeps legacy jobs on their host until explicit replacement and saved media offline", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const directory = await createOwnerDirectory();
	const saved = randomUUID();
	const pending = randomUUID();
	const respond = jobResponses();
	const fixtures = startProviderFixtures((request, path) =>
		respond(request, path.replace("/legacy-toapis/status/", "/toapis/status/")),
	);
	let server: Studio | undefined;
	try {
		await seedLegacyJobs(directory, saved, pending);
		server = await startStudio(directory, "0", false, fixtures.env);
		await claimStudio(page, server);
		const { origin, port } = server.origin;
		const settings = `${settingsUrl(server)}/toapis`;
		await page.goto(settings);
		await showsState(page, "Reconnect required");
		await expect(connection(page)).toContainText("https://toapis.com");
		await expect(page.getByLabel("API key")).toHaveAccessibleDescription(
			/https:\/\/api\.toapis\.com/,
		);
		const replace = page.getByRole("checkbox", { name: "Replace the legacy key" });
		await expect(replace).not.toBeChecked();
		await expect(replace).toHaveAttribute("required", "");
		await expect(replace).toHaveAccessibleDescription(
			/2 jobs still need the legacy key.*same key again/,
		);

		const consent = { origin: "https://api.toapis.com", revision: "1", legacyJobs: "2" };
		const refused = async (fields: Record<string, string>) => {
			const response = await ownerRequest(page).post(`${settings}?/connect`, {
				headers: { origin, "x-sveltekit-action": "true" },
				form: { provider: "toapis", key: keys.restricted, jobWarning: "seen", ...fields },
			});
			expect(response.status()).toBe(409);
			assertRedacted(await response.text());
		};
		await refused({}); // A pre-upgrade form.
		await refused(consent); // No explicit replacement.
		expect(fixtures.requests).toEqual([]);
		await replace.check();
		expect(await submit(page, "Connect", keys.rejected)).toBe(422);
		await showsState(page, "Reconnect required");
		await expect(replace).not.toBeChecked();

		// A refused replacement leaves the old key usable, including after a restart.
		await server.stop();
		assertRedacted(server.diagnostics());
		server = undefined;
		server = await startStudio(directory, port, false, fixtures.env);
		await page.goto(`${origin}/jobs`);
		const waiting = page.locator(`#job-${pending}`);
		const refresh = waiting.getByRole("button", { name: "Refresh status" });
		await expect(refresh).toBeEnabled();
		const finished = page.locator(`#job-${saved}`);
		await finished.getByRole("button", { name: "Refresh status" }).click();
		const open = finished.getByRole("link", { name: "Open saved image" });
		await expect(open).toBeVisible({ timeout: 15_000 });
		await page.goto(settings);
		await expect(replace).toHaveAccessibleDescription(/1 job still needs the legacy key/);
		await refused({ ...consent, replaceLegacy: "yes" }); // Count changed.
		await replace.check();
		expect(await submit(page, "Connect", keys.restricted)).toBe(200);
		await showsState(page, "Connected");
		await expect(replace).toHaveCount(0);
		await refused({ ...consent, legacyJobs: "1", replaceLegacy: "yes" }); // Revision changed.
		await toapisSection(page, "Models");
		await expect(
			page.getByText(/^ToAPIs did not list doubao-seedream-5-5 for this key/),
		).toBeVisible();
		await page.goto(`${origin}/jobs`);
		await expect(waiting).toContainText("original API key");
		await expect(refresh).toHaveCount(0);
		await open.click();
		const media = await ownerRequest(page).get(`${origin}/gallery/${saved}/media`);
		expect(await media.body()).toEqual(referencePng);
		const diagnostics = await ownerRequest(page).get(`${origin}/settings/diagnostics/__data.json`);
		expect(diagnostics.ok()).toBe(true);
		assertRedacted(await diagnostics.text());
		assertRedacted(server.diagnostics());
		expect(fixtures.requests).toEqual([
			{ path: "/toapis/models", method: "GET", key: keys.rejected },
			{ path: "/legacy-toapis/status/toapis-fixture-1", method: "GET", key: keys.toapis },
			{ path: "/media/image", method: "GET", key: null },
			{ path: "/toapis/models", method: "GET", key: keys.restricted },
		]);
	} finally {
		await server?.stop();
		await fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("an open Settings page warns before changing a key needed by a new job", async ({ page }) => {
	const directory = await createOwnerDirectory();
	const fixtures = startProviderFixtures(jobResponses());
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixtures.env);
		await claimStudio(page, server);
		await page.goto(settingsUrl(server));
		await selectProvider(page, "ToAPIs");
		expect(await submit(page, "Connect", keys.toapis)).toBe(200);
		const warning = page.getByText(/Jobs still need this key/);
		await expect(warning).toHaveCount(0);

		const studio = await page.context().newPage();
		await studio.goto(new URL("/image", server.origin).href);
		// "Use example" works only after hydration. The shell enables Menu once its children mount.
		await expect(
			studio.getByRole("button", { name: "Menu", exact: true, includeHidden: true }),
		).toBeEnabled();
		await studio.getByRole("button", { name: "Use example" }).press("Enter");
		await studio.getByRole("button", { name: "Review request", exact: true }).press("Enter");
		await studio.getByRole("checkbox", { name: /unknown cost/i }).check();
		await studio.getByRole("button", { name: "Queue 1 request" }).press("Enter");
		await viewQueuedJob(studio);

		expect(await submit(page, "Replace key", keys.toapis)).toBe(409);
		await expect(warning).toBeVisible();
		for (const name of ["Remove key", "Replace key"]) {
			await expect(page.getByRole("button", { name, exact: true })).toHaveAccessibleDescription(
				/unsaved results/,
			);
		}
		expect(fixtures.requests.filter(({ path }) => path === "/toapis/models")).toHaveLength(1);
		expect(await submit(page, "Remove key")).toBe(200);
		await studio.reload();
		await expect(studio.getByRole("article")).toContainText("original API key");
		await expect(studio.getByRole("button", { name: "Refresh status" })).toHaveCount(0);
	} finally {
		await server?.stop();
		fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

test("removing a connection while the built server checks a replacement leaves it disconnected", async ({
	page,
}) => {
	const directory = await createOwnerDirectory();
	const fixtures = startProviderFixtures();
	let server: Studio | undefined;
	try {
		server = await startStudio(directory, "0", false, fixtures.env);
		await claimStudio(page, server);
		expect(
			(await postAction(ownerRequest(page), server, "connect", "poyo", keys.poyo)).status(),
		).toBe(200);
		const replacement = postAction(ownerRequest(page), server, "connect", "poyo", keys.slow);
		try {
			await Promise.race([
				fixtures.slowStarted,
				replacement.then(() => {
					throw new Error("Replacement completed before reaching the delayed fixture.");
				}),
			]);
			expect(
				(await postAction(ownerRequest(page), server, "connect", "poyo", keys.poyo)).status(),
			).toBe(409);
			await connectProvider(page, server.origin.origin, "toapis", keys.toapis);
			expect((await postAction(ownerRequest(page), server, "remove", "poyo")).status()).toBe(200);
		} finally {
			fixtures.releaseSlow();
		}
		const result = await replacement;
		expect(result.status()).toBe(409);
		assertRedacted(await result.text());
		// An old link to one provider still opens it.
		await page.goto(`${settingsUrl(server)}?provider=poyo`);
		await expect(page).toHaveURL(`${settingsUrl(server)}/poyo`);
		await showsState(page, "Disconnected");
		await selectProvider(page, "ToAPIs");
		await showsState(page, "Connected");
		expect(fixtures.requests).toEqual([
			{ path: "/poyo/balance", method: "GET", key: keys.poyo },
			{ path: "/poyo/balance", method: "GET", key: keys.slow },
			{ path: "/toapis/models", method: "GET", key: keys.toapis },
		]);
	} finally {
		await server?.stop();
		await fixtures.stop();
		await rm(directory, { recursive: true, force: true });
	}
});

for (const [outcome, key, message] of [
	["accepted", keys.poyo, "Key accepted and saved."],
	["rejected", keys.rejected, "The provider rejected this key."],
	["unavailable", keys.unavailable, "The provider check is unavailable. Try again later."],
] as const) {
	test(`Settings preserves the selected provider and the pending provider’s ${outcome} result`, async ({
		page,
	}) => {
		const directory = await createOwnerDirectory();
		const fixtures = startProviderFixtures();
		const delayed = Promise.withResolvers<void>();
		const deliver = Promise.withResolvers<void>();
		let server: Studio | undefined;
		try {
			server = await startStudio(directory, "0", false, fixtures.env);
			await claimStudio(page, server);
			await page.goto(settingsUrl(server));
			const poyoConnect = (url: URL) =>
				url.pathname === "/settings/providers/poyo" && url.search === "?/connect";
			await page.route(poyoConnect, async (route) => {
				const response = await route.fetch();
				delayed.resolve();
				await deliver.promise;
				await route.fulfill({ response });
			});
			await page.getByLabel("API key").fill(key);
			await page.getByRole("button", { name: "Connect", exact: true }).press("Enter");
			await delayed.promise;
			await expect(page.getByRole("button", { name: "Checking key…" })).toBeFocused();
			await providerLink(page, "ToAPIs").click();
			await expect(page.getByLabel("API key")).toBeEnabled();
			expect(await submit(page, "Connect", keys.toapis)).toBe(200);
			await expect(page.getByRole("status")).toHaveText("Key accepted and saved.");
			const finished = page.waitForResponse((response) =>
				key === keys.poyo
					? response.request().method() === "GET" && response.url().includes("__data.json")
					: response.request().method() === "POST" && poyoConnect(new URL(response.url())),
			);
			deliver.resolve();
			await finished;
			await expect(providerLink(page, "ToAPIs")).toHaveAttribute("aria-current", "page");
			await showsState(page, "Connected");
			await providerLink(page, "Poyo.ai").click();
			await showsState(page, key === keys.poyo ? "Connected" : "Disconnected");
			await expect(page.getByRole(key === keys.poyo ? "status" : "alert")).toHaveText(message);
		} finally {
			deliver.resolve();
			await server?.stop();
			await fixtures.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}
