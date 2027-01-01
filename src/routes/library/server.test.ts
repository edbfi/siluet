import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { testDoor } from "../../../tests/fixtures/door";
import { admit } from "../../lib/server/http/admission";
import { POST } from "./+server";

test("search needs a live session, keeps results private and refuses invalid filters without echoing them", async () => {
	await using test = await testDoor();
	const { door } = test;
	const { bearer } = await test.setUp();
	const query = { view: "jobs", filters: { prompt: "private" } };
	function ask(body: unknown, token = bearer) {
		const event = {
			request: new Request("http://127.0.0.1:3000/library", {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			route: { id: "/library" },
			locals: { studio: door.studio },
		} as unknown as RequestEvent;
		return door.admit(() => admit(event, () => POST(event as never), door));
	}
	expect((await ask(query, "expired")).status).toBe(401);
	for (const bad of [
		{ ...query, view: "other" },
		{ ...query, after: "0.1", before: "0.2" },
		{ ...query, around: "a", after: "0.1" },
		{ ...query, after: "1 OR true" },
		{ ...query, ids: [] },
		{ ...query, ids: "private" },
		{ ...query, ids: ["a", ""] },
		{ ...query, ids: Array(201).fill("a") },
		{ ...query, ids: ["a"], after: "0.1" },
		{ ...query, ids: ["a"], before: "0.1" },
		{ ...query, ids: ["a"], around: "a" },
		{ ...query, filters: { prompt: "private".repeat(100) } },
		{ ...query, filters: { prompt: [1] } },
		{ ...query, filters: { from: "2026-02-29" } },
		{ ...query, filters: { from: "2026-01-02", to: "2026-01-01" } },
		{ ...query, filters: { state: "not-a-state" } },
		{ ...query, filters: { kind: "other" } },
		{ view: "gallery", filters: { state: "done" } },
	]) {
		const refusal = await ask(bad);
		expect(refusal.status).toBe(400);
		expect(await refusal.text()).not.toContain("private");
	}
	for (const view of ["jobs", "gallery"]) {
		const response = await ask({
			...query,
			view,
			ids: Array.from({ length: 200 }, (_, id) => String(id)),
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toMatchObject({ items: [], scanned: 0, moreToScan: false });
	}
	await door.close();
	expect((await ask(query)).status).toBe(423);
});
