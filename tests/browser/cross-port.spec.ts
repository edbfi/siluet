import { expect } from "@playwright/test";
import { claimStudio, openFile, test } from "./studio-test";

/** Another web app on the same computer, which the owner might visit in the same browser. */
function otherApp(hostname: string) {
	const seen: Record<string, string>[] = [];
	const server = Bun.serve({
		hostname,
		port: 0,
		fetch(request) {
			seen.push(Object.fromEntries(request.headers));
			return new Response("<!doctype html><title>Other</title>", {
				headers: { "content-type": "text/html" },
			});
		},
	});
	const origin = `http://${hostname === "::1" ? "[::1]" : hostname}:${server.port}`;
	return { origin, seen, stop: () => server.stop(true) };
}

for (const host of ["127.0.0.1", "::1"])
	test(`another port on ${host} receives nothing and can do nothing`, async ({
		page,
		context,
		start,
	}) => {
		const studio = await start({ host });
		const other = otherApp(host);
		try {
			const { origin } = studio;
			const resumes: string[] = [];
			const bearers = new Set<string>();
			page.on("request", (request) => {
				const { authorization } = request.headers();
				if (authorization) bearers.add(authorization);
			});
			// Only once it is answered: a copy that overtakes its original would be the first to use it.
			page.on("response", (response) => {
				const request = response.request();
				if (request.url().endsWith("/owner/resume")) resumes.push(request.postData() ?? "");
			});
			await claimStudio(page, studio);
			await openFile(page, studio, "Tide study.webp");
			const image = page.getByRole("dialog").getByAltText("Tide study.webp");
			await expect
				.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
				.toBeGreaterThan(0);
			const installation = await page
				.locator('meta[name="siluet-installation"]')
				.getAttribute("content");

			const visitor = await context.newPage();
			await visitor.goto(other.origin);
			const stored = await visitor.evaluate(async (channel) => {
				const heard: unknown[] = [];
				new BroadcastChannel(channel).onmessage = ({ data }) => heard.push(data);
				Object.assign(globalThis, { heard });
				return {
					cookie: document.cookie,
					storage: localStorage.length,
					databases: (await indexedDB.databases?.())?.length ?? 0,
					workers: (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
				};
			}, `siluet-owner-${installation}`);
			expect(stored).toEqual({ cookie: "", storage: 0, databases: 0, workers: 0 });

			// Nothing it asks for comes back: not data, a signature challenge, a file or a download.
			const attempts = await visitor.evaluate(async (studio) => {
				const outcome = (request: Promise<Response>) =>
					request.then(
						({ type }) => type,
						({ name }: Error) => name,
					);
				const element = (tag: "img" | "video") =>
					new Promise((resolve) => {
						const media = document.createElement(tag);
						media.onload = () => resolve("loaded");
						media.addEventListener("loadeddata", () => resolve("loaded"));
						media.onerror = () => resolve("error");
						media.src = `${studio}/media/tide.web${tag === "img" ? "p" : "m"}`;
					});
				const post = { method: "POST", credentials: "include" } as const;
				return {
					data: await outcome(fetch(`${studio}/gallery/__data.json`, { credentials: "include" })),
					challenge: await outcome(
						fetch(`${studio}/owner/challenge`, { ...post, body: '{"purpose":"resume"}' }),
					),
					code: await outcome(fetch(`${studio}/media/tide.webp/code`, post)),
					image: await element("img"),
					video: await element("video"),
				};
			}, origin);
			expect(attempts).toEqual({
				data: "TypeError",
				challenge: "TypeError",
				code: "TypeError",
				image: "error",
				video: "error",
			});

			// The studio refuses by itself, whatever the browser does.
			const raw = (path: string, init: RequestInit = {}) => fetch(origin + path, init);
			for (const path of ["/owner/challenge", "/owner/sign-out", "/download", "/media/a/code"]) {
				const response = await raw(path, {
					method: "POST",
					body: "{}",
					headers: { origin: other.origin, "content-type": "application/json" },
				});
				expect([path, response.status]).toEqual([path, 403]);
			}
			const [authorization] = bearers;
			const allowed = await raw("/media/tide.webp", { headers: { authorization } });
			expect(allowed.status).toBe(200);
			await allowed.body?.cancel();
			for (const [name, value] of [
				["origin", other.origin],
				["sec-fetch-site", "same-site"],
			]) {
				const headers = { authorization, [name]: value };
				expect((await raw("/media/tide.webp", { headers })).status).toBe(403);
			}

			await page.goto(origin);
			await page.getByRole("button", { name: "Sign out" }).click();
			await expect(page).toHaveURL(`${origin}/sign-in`);
			// Everything seen on the way is worthless afterwards.
			for (const authorization of bearers)
				expect((await raw("/media/tide.webp", { headers: { authorization } })).status).toBe(401);
			expect(resumes.length).toBeGreaterThan(0);
			for (const body of resumes) {
				const headers = { origin, "content-type": "application/json" };
				expect((await raw("/owner/resume", { method: "POST", headers, body })).status).toBe(403);
			}
			expect(await visitor.evaluate(() => Reflect.get(globalThis, "heard"))).toEqual([]);
			for (const headers of other.seen) {
				expect(headers.cookie).toBeUndefined();
				expect(headers.authorization).toBeUndefined();
			}
		} finally {
			other.stop();
		}
	});
