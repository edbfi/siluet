import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import { idleMs } from "#lib/server/db/access-store.ts";
import { openInstallation } from "#lib/server/db/installation.ts";
import { claimOwner } from "#lib/server/db/owner-session.fixture.ts";
import { providerStore } from "#lib/server/db/provider-store.ts";
import { checkRequestSecurity } from "#lib/server/db/security-state.ts";
import { admit } from "#lib/server/http/admission.ts";
import { cacheControl } from "#lib/server/http/cache-control.ts";
import { createActivity } from "#lib/server/services/activity/activity.ts";
import { createUploadProgress } from "#lib/server/services/file-edit/upload-progress.ts";
import { createOwnerAccess } from "#lib/server/services/owner/access.ts";
import { createBearers } from "#lib/server/services/owner/bearers.ts";
import type { StudioRuntime } from "#lib/server/services/owner/runtime.ts";
import { createOwnerDirectory } from "../../../tests/fixtures/owner-directory";
import { GET } from "./+server";

const origin = new URL("http://127.0.0.1:4321");
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});

async function studio() {
	const dir = await createOwnerDirectory();
	cleanup.push(() => rm(dir, { recursive: true, force: true }));
	const install = await openInstallation(dir);
	cleanup.push(() => install.close());
	let time = 1_000_000_000_000;
	const clock = () => time;
	// Bearers live 10 minutes; this clock moves days, so each poll gets a fresh one.
	let monotonic = 0;
	const bearers = createBearers(() => monotonic);
	const access = createOwnerAccess(install, clock, origin.origin, bearers);
	await claimOwner(install, "owner", "digest", time);
	const runtime = {
		origin,
		installationId: install.id,
		hasOwner: install.hasOwner,
		// The real request gate: a poll passes it like any other request.
		checkAccess: () => checkRequestSecurity(install),
		access,
		activity: createActivity(
			install,
			createUploadProgress(),
			providerStore(install).jobReadability,
			clock,
		),
	} as unknown as StudioRuntime;
	async function poll(bearer: string | null) {
		const headers = new Headers(bearer ? { authorization: `Bearer ${bearer}` } : {});
		const url = new URL("/activity", origin);
		const event = {
			request: new Request(url, { headers }),
			route: { id: "/activity" },
			url,
			isDataRequest: false,
			locals: {},
		} as unknown as RequestEvent;
		return admit(event, (e) => GET(e as never), runtime, {
			"cache-control": cacheControl("/activity"),
		});
	}
	const dump = () =>
		install.use(async (c) => {
			const tables = await c.all<{ name: string }>(
				sql`SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name`,
			);
			return Promise.all(tables.map(({ name }) => c.all(sql.raw(`SELECT * FROM "${name}"`))));
		});
	return {
		poll,
		dump,
		run: (statement: ReturnType<typeof sql>) => install.use((c) => c.run(statement)),
		bearer: () => {
			monotonic += 1;
			return bearers.issue("digest");
		},
		advance: (ms: number) => {
			time += ms;
		},
	};
}

test("a poll answers only the activity fields, and leaves caching to the hook", async () => {
	const s = await studio();
	const response = await s.poll(s.bearer());
	expect(response.status).toBe(200);
	// The hook's `private, no-store` is the one source (cache-control.test.ts, security-headers.spec.ts).
	expect(response.headers.get("cache-control")).toBeNull();
	expect(await response.json()).toEqual({ items: [], overflow: 0, recent: [] });
});

test("polls leave last activity and the database unchanged, so an idle session still expires", async () => {
	const s = await studio();
	const before = await s.dump();
	// Six days of polling keep nothing alive.
	for (const step of [1, 86_400_000, 6 * 86_400_000 - 86_400_001]) {
		s.advance(step);
		expect((await s.poll(s.bearer())).status).toBe(200);
	}
	expect(await s.dump()).toEqual(before);
	// Seven days after the last real activity, the session has expired.
	s.advance(idleMs - 6 * 86_400_000);
	const expired = await s.poll(s.bearer());
	expect(expired.status).toBe(401);
	expect(await expired.json()).toEqual({
		message: "Sign in to open the studio.",
		location: "/sign-in",
	});
});

test("an unauthenticated poll gets 401 and no activity data", async () => {
	const s = await studio();
	for (const bearer of [null, "x".repeat(43)]) {
		const response = await s.poll(bearer);
		expect(response.status).toBe(401);
		const body = await response.json();
		expect(Object.keys(body).sort()).toEqual(["location", "message"]);
	}
});

test("a poll's only possible write is the gate closing on an inconsistent security state", async () => {
	const s = await studio();
	expect((await s.poll(s.bearer())).status).toBe(200);
	// Authentication is on with no factor: the gate fails closed and records it.
	await s.run(sql`UPDATE owner_security SET enabled=1 WHERE singleton=1`);
	const before = await s.dump();
	const refused = await s.poll(s.bearer());
	expect(refused.status).toBe(503);
	expect(Object.keys(await refused.json())).not.toContain("items");
	const after = await s.dump();
	expect(after).not.toEqual(before);
	await s.run(sql`UPDATE owner_security SET recovery_required=0 WHERE singleton=1`);
	expect(await s.dump()).toEqual(before);
});
