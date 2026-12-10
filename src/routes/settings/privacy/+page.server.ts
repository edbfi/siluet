import { error, fail, redirect } from "@sveltejs/kit";
import type { PromptOutcome } from "#lib/server/services/prompts/privacy.ts";
import { confirmed } from "#lib/server/services/prompts/privacy.ts";
import { promptMessages } from "#lib/shared/prompts/privacy.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, url }) => {
	const [setting, prompts] = await Promise.all([
		locals.studio.cleaning.read().catch(() => null),
		locals.studio.prompts.status().catch(() => null),
	]);
	if (!setting || !prompts) error(503, "The privacy settings are unavailable.");
	return { ...setting, prompts, offer: url.searchParams.has("offer") };
};

/** A revision field, or a 400: the page always sends the revision it read. */
function revision(data: FormData, name: string) {
	const value = Number(data.get(name));
	if (!Number.isSafeInteger(value) || value < 0) error(400, "Reload Settings and try again.");
	return value;
}
const promptRequest = (data: FormData) => ({
	enabled: data.get("prompts") === "on",
	expectedRevision: revision(data, "promptsRevision"),
	confirm: confirmed(data.get("confirm")),
});

/** The Save prompts row after an action: the committed setting with its count and state. */
async function answer(locals: App.Locals, outcome: PromptOutcome) {
	const status = await locals.studio.prompts.status().catch(() => null);
	const prompts = status ?? { ...outcome.prompts, count: null, state: "available", remains: false };
	if (outcome.status === 200) return { prompts, message: "Saved." };
	return fail(outcome.status, { prompts, message: promptMessages[outcome.reason] });
}

export const actions = {
	/** Remove metadata before upload (D10), the action the page's default once was. */
	cleaning: async ({ locals, request }) => {
		const data = await request.formData();
		const expected = revision(data, "expectedRevision");
		const enabled = data.get("enabled") === "on";
		const result = await locals.studio.cleaning.set(enabled, expected).catch(() => null);
		if (!result) return fail(503, { message: "Siluet could not save this setting. Try again." });
		const { saved, ...stored } = result;
		if (!saved) return fail(409, { ...stored, message: "Changed in another tab" });
		// A change retires every copy prepared under an earlier revision before anyone reviews it.
		if (stored.revision !== expected) await locals.studio.stages.retireAll(stored.revision);
		return { ...stored, message: "Saved." };
	},
	/** Save prompts: turn it on or off, or Delete now while it is off. */
	prompts: async ({ locals, request }) => {
		const data = await request.formData();
		const outcome = await locals.studio.prompts.privacy.set(promptRequest(data)).catch(() => null);
		if (!outcome) return fail(503, { message: "Siluet could not save this setting. Try again." });
		return answer(locals, outcome);
	},
	/** Delete now for files an earlier period left behind while storing is on. */
	sweep: async ({ locals, request }) => {
		const data = await request.formData();
		const outcome = await locals.studio.prompts.privacy
			.sweep(revision(data, "promptsRevision"))
			.catch(() => null);
		if (!outcome) return fail(503, { message: "Siluet couldn't delete the files. Try again." });
		return answer(locals, outcome);
	},
	/** Setup's Continue: both settings in one transaction, then Studio home. */
	offer: async ({ locals, request }) => {
		const data = await request.formData();
		const cleaning = {
			enabled: data.get("cleaning") === "on",
			expectedRevision: revision(data, "cleaningRevision"),
		};
		const outcome = await locals.studio.prompts.privacy
			.offer(cleaning, promptRequest(data))
			.catch(() => null);
		if (!outcome) return fail(503, { message: "Siluet could not save these settings. Try again." });
		// A changed cleaning revision retires earlier copies, even when the deletion failed.
		if (outcome.status !== 409 && outcome.cleaning.revision !== cleaning.expectedRevision)
			await locals.studio.stages.retireAll(outcome.cleaning.revision);
		if (outcome.status === 200) redirect(303, "/");
		const prompts = (await locals.studio.prompts.status().catch(() => null)) ?? {
			...outcome.prompts,
			count: null,
			state: "available" as const,
			remains: false,
		};
		return fail(outcome.status, {
			cleaning: outcome.cleaning,
			prompts,
			message: promptMessages[outcome.reason],
		});
	},
} satisfies Actions;
