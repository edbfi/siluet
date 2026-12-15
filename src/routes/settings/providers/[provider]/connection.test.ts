import { describe, expect, test } from "bun:test";
import type { ProviderId } from "#lib/shared/providers/connections.ts";
import { toapisOrigin } from "#lib/shared/providers/toapis-origin.ts";
import { load } from "../+page.server";
import { actions, load as connectionPage } from "./+page.server";

type Call = [operation: string, provider: string, ...rest: unknown[]];
function event(params: { provider: string }, form: Record<string, string>) {
	const calls: Call[] = [];
	const body = new FormData();
	for (const [key, value] of Object.entries(form)) body.set(key, value);
	const studio = {
		jobs: { needsCredential: async () => false },
		providers: {
			toapisConnection: async () => ({ revision: 1, legacyJobs: 3 }),
			connect: async (...args: unknown[]) => {
				calls.push(["connect", ...(args as [string])]);
				return "connected";
			},
			remove: async (...args: unknown[]) => {
				calls.push(["remove", ...(args as [string])]);
				return "removed";
			},
		},
	};
	return {
		calls,
		event: {
			params,
			locals: { studio },
			request: new Request("http://127.0.0.1/settings/providers/x", { method: "POST", body }),
		} as never,
	};
}
const status = async (work: Promise<unknown>) => {
	try {
		await work;
		return "resolved";
	} catch (thrown) {
		return (thrown as { status?: number }).status;
	}
};

describe("credential actions", () => {
	test("take the provider from the route", async () => {
		const connect = event(
			{ provider: "toapis" },
			{ key: "secret", origin: toapisOrigin, revision: "0" },
		);
		expect(await actions.connect(connect.event)).toMatchObject({
			provider: "toapis",
			outcome: "connected",
		});
		expect(connect.calls).toEqual([
			["connect", "toapis", "secret", false, { origin: toapisOrigin, revision: 0 }],
		]);
		const remove = event({ provider: "poyo" }, { provider: "poyo" });
		expect(await actions.remove(remove.event)).toMatchObject({ provider: "poyo" });
		expect(remove.calls).toEqual([["remove", "poyo", false]]);
	});

	test("only the current ToAPIs form can authorize a key check", async () => {
		const current = { origin: toapisOrigin, revision: "1" };
		const stale: Record<string, string>[] = [
			{},
			{ revision: "1" },
			{ origin: toapisOrigin },
			{ ...current, origin: "https://toapis.com" },
			{ ...current, revision: "" },
			{ ...current, revision: "1e0" },
			{ ...current, legacyJobs: "0" },
			{ ...current, replaceLegacy: "yes" },
			{ ...current, legacyJobs: "0", replaceLegacy: "no" },
			{ ...current, legacyJobs: "-1", replaceLegacy: "yes" },
		];
		for (const fields of stale) {
			const action = event(
				{ provider: "toapis" },
				{ key: "secret", jobWarning: "seen", ...fields },
			);
			expect(await actions.connect(action.event)).toMatchObject({ status: 409 });
			expect(action.calls).toEqual([]);
		}
	});

	test("General pairs the legacy count with the revision and only passes explicit consent", async () => {
		const form = event(
			{ provider: "toapis" },
			{
				origin: toapisOrigin,
				revision: "1",
				legacyJobs: "3",
				replaceLegacy: "yes",
				jobWarning: "seen",
				key: "candidate",
			},
		);
		const page = await connectionPage(form.event);
		expect(page.toapis).toEqual({ revision: 1, legacyJobs: 3 });
		expect(page.legacy?.title).toBe("3 jobs still need the legacy key.");
		await actions.connect(form.event);
		expect(form.calls).toEqual([
			[
				"connect",
				"toapis",
				"candidate",
				true,
				{ origin: toapisOrigin, revision: 1, legacyJobs: 3 },
			],
		]);
	});

	test("refuse a form provider that differs from the route, and an unknown route", async () => {
		const mismatch = event({ provider: "poyo" }, { provider: "toapis", key: "secret" });
		expect(await status(actions.connect(mismatch.event))).toBe(400);
		const unknown = event({ provider: "other" }, { key: "secret" });
		expect(await status(actions.remove(unknown.event))).toBe(404);
		expect([...mismatch.calls, ...unknown.calls]).toEqual([]);
	});
});

describe("/settings/providers", () => {
	const statuses = (connected: ProviderId[]) => ({
		providers: (["poyo", "toapis"] as const).map((id) => ({
			id,
			state: connected.includes(id) ? "connected" : "disconnected",
		})),
	});
	const opened = async (search: string, connected: ProviderId[]) => {
		try {
			await load({
				url: new URL(`http://127.0.0.1/settings/providers${search}`),
				parent: async () => statuses(connected),
			} as never);
		} catch (thrown) {
			const { status, location } = thrown as { status: number; location: string };
			return [status, location];
		}
		return null;
	};
	test("opens the requested provider, else the first connected one, else Poyo.ai", async () => {
		expect(await opened("?provider=toapis", [])).toEqual([307, "/settings/providers/toapis"]);
		expect(await opened("", ["toapis"])).toEqual([307, "/settings/providers/toapis"]);
		expect(await opened("", ["poyo", "toapis"])).toEqual([307, "/settings/providers/poyo"]);
		expect(await opened("", [])).toEqual([307, "/settings/providers/poyo"]);
		expect(await opened("?provider=%2F%2Fevil", ["toapis"])).toEqual([
			307,
			"/settings/providers/toapis",
		]);
	});
});
