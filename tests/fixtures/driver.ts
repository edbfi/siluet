import {
	type Driver,
	ProviderError,
	type Submission,
	type Submitted,
	type TaskState,
} from "../../src/lib/core/driver";

/** The keys the fixture provider knows. Any other key is refused. */
export const fixtureKeys = { valid: "fixture-valid-key", offline: "fixture-offline-key" };

/** Where the fixture provider is. Journeys answer for it themselves. */
export const fixtureHost = "provider.example.com";
const address = `https://${fixtureHost}`;

/** What the fixture provider receives for a new task. */
export type FixtureSubmission = Pick<Submission, "operation" | "model" | "input">;

/** A provider whose replies already have the shape that Siluet wants. */
export const fixtureDriver = {
	id: "fixture",
	name: "Fixture Provider",
	limits: {
		submit: { count: 2, perMs: 1000 },
		status: { count: 20, perMs: 1000 },
		upload: { count: 2, perMs: 1000 },
	},
	operations: { generate: { route: "POST /generate" }, extend: { route: "POST /extend" } },
	reservedFields: ["model"],
	async checkKey({ key }) {
		if (key === fixtureKeys.offline) throw new ProviderError("unavailable", "No answer.");
		if (key !== fixtureKeys.valid)
			throw new ProviderError("unauthorized", `The key ${key} has expired.`);
	},
	async submit({ fetch }, { operation, model, input }) {
		try {
			const body = JSON.stringify({ operation, model, input } satisfies FixtureSubmission);
			const reply = await fetch(`${address}/submit`, { method: "POST", body });
			return (await reply.json()) as Submitted;
		} catch {
			return { outcome: "unknown", message: "No complete reply arrived." };
		}
	},
	async status({ fetch }, _operation, task) {
		const reply = await fetch(`${address}/tasks/${task}`, {});
		return (await reply.json()) as TaskState;
	},
	async balance({ fetch }) {
		const reply = await fetch(`${address}/balance`, {});
		return (await reply.json()) as { amount: number; currency: "credits" };
	},
	async upload({ fetch }, { stream }) {
		const reply = await fetch(`${address}/upload`, { method: "POST", body: stream() });
		return (await reply.json()) as { url: string };
	},
} satisfies Driver;
