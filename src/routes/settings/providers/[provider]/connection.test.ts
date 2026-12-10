import { describe, expect, test } from "bun:test";
import type { ProviderId } from "#lib/shared/providers/connections.ts";
import { load } from "../+page.server";
import { actions } from "./+page.server";

type Call = [operation: string, provider: string, ...rest: unknown[]];
function event(params: { provider: string }, form: Record<string, string>) {
	const calls: Call[] = [];
	const body = new FormData();
	for (const [key, value] of Object.entries(form)) body.set(key, value);
	const studio = {
		jobs: { needsCredential: async () => false },
		providers: {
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
		const connect = event({ provider: "toapis" }, { key: "secret" });
		expect(await actions.connect(connect.event)).toMatchObject({
			provider: "toapis",
			outcome: "connected",
		});
		expect(connect.calls).toEqual([["connect", "toapis", "secret", false]]);
		const remove = event({ provider: "poyo" }, { provider: "poyo" });
		expect(await actions.remove(remove.event)).toMatchObject({ provider: "poyo" });
		expect(remove.calls).toEqual([["remove", "poyo", false]]);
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
