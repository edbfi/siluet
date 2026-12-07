import { rm } from "node:fs/promises";
import { request as apiRequest, expect, type Page } from "@playwright/test";
import { createOwnerDirectory } from "../fixtures/owner-directory";
import { startStudio } from "./built-studio";
import { claimOwner, ownerRequest } from "./owner-session";
import { test } from "./studio-test";

/** Statuses of this page's session renewals and data loads, in order. */
function watch(page: Page) {
	const seen: string[] = [];
	page.on("response", (response) => {
		const path = new URL(response.url()).pathname;
		if (path === "/owner/resume" || path.endsWith("/__data.json"))
			seen.push(`${path} ${response.status()}`);
	});
	return seen;
}

for (const client of ["Jobs", "ownerRequest"]) {
	test(`${client} retries a lost resume challenge and signs once`, async ({ context, page }) => {
		const directory = await createOwnerDirectory();
		const server = await startStudio(directory);
		try {
			await claimOwner(page, server, crypto.randomUUID());
			// A fresh Jobs tab must bind the stored key. Keep the listener running so the test
			// controls when the challenge fails.
			const target = client === "Jobs" ? await context.newPage() : page;
			const { origin } = server.origin;

			const requests: string[] = [];
			await target.route("**/owner/challenge", (route) => {
				if (route.request().postDataJSON().purpose !== "resume") return route.fallback();
				requests.push("/owner/challenge");
				return requests.length === 1 ? route.abort() : route.continue();
			});
			target.on("request", (request) => {
				if (new URL(request.url()).pathname === "/owner/resume") requests.push("/owner/resume");
			});
			const expected = ["/owner/challenge", "/owner/challenge", "/owner/resume"];
			if (client === "Jobs") {
				await target.goto(`${origin}/jobs`);
				await expect.poll(() => requests).toEqual(expected);
				await expect(target.getByRole("heading", { name: "No jobs yet" })).toBeVisible();
			} else {
				const response = await ownerRequest(target).get(`${origin}/jobs/__data.json`);
				expect(response.status()).toBe(200);
			}
			expect(requests).toEqual(expected);
		} finally {
			await server.stop();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("restarts between challenge, resume and resend recover as the session table says", async ({
	page,
}) => {
	test.setTimeout(90000);
	const directory = await createOwnerDirectory();
	let server = await startStudio(directory);
	const origin = server.origin.origin;
	// Sessions persist; challenges and bearers live in memory and are lost.
	const restart = async () => {
		const port = server.origin.port;
		await server.stop();
		server = await startStudio(directory, port);
	};
	// Each step waits for a studio restart, which a slow runner can take seconds to finish.
	const restarted = { timeout: 15000 };
	try {
		await claimOwner(page, server, crypto.randomUUID());
		const seen = watch(page);
		const heading = (name: string) => page.getByRole("heading", { name, exact: true });

		// Between challenge and resume: the resume's nonce is gone (403); the tab takes a fresh
		// challenge and resumes once.
		let first = true;
		let expiredNonce: string | undefined;
		let expiredNonceRequests = 0;
		let expiredNonceReply = "";
		await page.route("**/owner/resume", async (route) => {
			if (!expiredNonce || route.request().postDataJSON()?.nonce !== expiredNonce)
				return route.fallback();

			// Give the deliberately expired nonce a fresh connection to the restarted server.
			expiredNonceRequests++;
			const connection = await apiRequest.newContext();
			try {
				const response = await connection.fetch(route.request(), {
					maxRedirects: 0,
					maxRetries: 0,
				});
				expiredNonceReply = await response.text();
				await route.fulfill({ response });
			} finally {
				await connection.dispose();
			}
		});
		await page.route("**/owner/challenge", async (route) => {
			if (!first) return route.fallback();
			first = false;
			const response = await route.fetch();
			expiredNonce = (await response.json()).nonce;
			await restart();
			await route.fulfill({ response });
		});
		await page.goto(`${origin}/jobs`);
		await expect(page.getByRole("heading", { name: "No jobs yet" })).toBeVisible(restarted);
		await page.unroute("**/owner/challenge");
		await page.unroute("**/owner/resume");
		expect(expiredNonceRequests).toBe(1);
		expect(JSON.parse(expiredNonceReply)).toMatchObject({ reason: "invalid-signature" });
		expect(seen.filter((entry) => entry.startsWith("/owner/resume"))).toEqual([
			"/owner/resume 403",
			"/owner/resume 200",
		]);

		// Between resume and the next request: the hook refuses the lost bearer, and the request
		// is resent once with a renewed one.
		seen.length = 0;
		await restart();
		await page.getByRole("link", { name: "Gallery" }).first().click();
		await expect(heading("Gallery")).toBeVisible(restarted);
		expect(seen).toEqual([
			"/gallery/__data.json 401",
			"/owner/resume 200",
			"/gallery/__data.json 200",
		]);

		// Between the renewal and its resend: the resend meets a second refusal and fails with a
		// TypeError, which the navigation shows as the error page. The tab stays bound: its next
		// request renews and goes through, without a sign-in.
		seen.length = 0;
		await restart();
		first = true;
		await page.route("**/owner/resume", async (route) => {
			if (!first) return route.fallback();
			first = false;
			const response = await route.fetch();
			await restart();
			await route.fulfill({ response });
		});
		await page.getByRole("link", { name: "Jobs" }).first().click();
		await expect(page.getByRole("alert")).toHaveText("Internal Error", restarted);
		expect(seen).toEqual(["/jobs/__data.json 401", "/owner/resume 200", "/jobs/__data.json 401"]);
		seen.length = 0;
		await page.getByRole("link", { name: "Open the studio" }).click();
		await expect(heading("Studio home")).toBeVisible(restarted);
		await expect(page).toHaveURL(`${origin}/`);
		expect(seen).toEqual(["/__data.json 401", "/owner/resume 200", "/__data.json 200"]);
	} finally {
		await server.stop();
		await rm(directory, { recursive: true, force: true });
	}
});
