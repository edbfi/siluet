import type { Driver } from "../../src/lib/core/driver";

/** The keys the fixture provider knows. Any other key is refused. */
export const fixtureKeys = { valid: "fixture-valid-key", offline: "fixture-offline-key" };

/** A provider that answers by itself, without any address to contact. */
export const fixtureDriver = {
	id: "fixture",
	name: "Fixture Provider",
	limits: {
		submit: { count: 2, perMs: 1000 },
		status: { count: 2, perMs: 1000 },
		upload: { count: 2, perMs: 1000 },
	},
	operations: { generate: { route: "POST /generate" } },
	reservedFields: ["model"],
	async checkKey({ key }) {
		if (key === fixtureKeys.offline) return "unreachable";
		return key === fixtureKeys.valid ? "valid" : "invalid";
	},
	submit: async () => ({ outcome: "accepted", task: "task" }),
	status: async () => ({ state: "running" }),
} satisfies Driver;
