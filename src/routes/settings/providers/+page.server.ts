import { error, fail, type RequestEvent } from "@sveltejs/kit";
import type { Driver } from "#lib/core/driver.ts";
import type { KeyOutcome, ProviderKeys } from "#lib/server/provider-keys.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals }) => ({
	providers: (await locals.studio.providerKeys.statuses()).map((status) => ({
		...status,
		hasBalance: locals.studio.drivers.some(({ id, balance }) => id === status.id && balance),
	})),
});

const messages: Record<Extract<KeyOutcome, string>, string> = {
	connected: "Key accepted and saved.",
	valid: "The provider accepts the saved key.",
	removed: "Key removed.",
	malformed: "Enter a valid API key.",
	unreachable: "The provider could not be reached. Try again later.",
	busy: "Another check of this key is running. Try again when it finishes.",
	throttled: "Too many checks. Try again in a minute.",
	changed: "The key was changed in another tab during this check. Try again.",
	missing: "No key is saved.",
};
const done: readonly KeyOutcome[] = ["connected", "valid", "removed"];

const action =
	(run: (keys: ProviderKeys, driver: Driver, key: string) => Promise<KeyOutcome>) =>
	async ({ locals, request }: RequestEvent) => {
		const form = await request.formData();
		const driver = locals.studio.drivers.find(({ id }) => id === form.get("provider"));
		if (!driver) error(404, "This provider is not available.");
		const key = form.get("key");
		const outcome = await run(
			locals.studio.providerKeys,
			driver,
			typeof key === "string" ? key : "",
		);
		const message =
			typeof outcome === "string" ? messages[outcome] : `Key not accepted: ${outcome.refused}`;
		const feedback = { provider: driver.id, message };
		return done.includes(outcome) ? feedback : fail(400, feedback);
	};

export const actions = {
	connect: action((keys, driver, key) => keys.connect(driver, key)),
	check: action((keys, driver) => keys.check(driver)),
	remove: action((keys, driver) => keys.remove(driver)),
} satisfies Actions;
