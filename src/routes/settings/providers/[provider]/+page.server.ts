import { error, fail, type RequestEvent } from "@sveltejs/kit";
import { providerIds, providerStorageRepairMessage } from "#lib/shared/providers/connections.ts";
import type { Actions } from "./$types";

const messages = {
	"job-warning": {
		status: 409,
		message: "Jobs now need this key. Review the warning before changing the connection.",
	},
	connected: { message: "Key accepted and saved." },
	removed: { message: "Key removed." },
	rejected: { status: 422, message: "The provider rejected this key." },
	unavailable: { status: 503, message: "The provider check is unavailable. Try again later." },
	"rate-limited": {
		status: 429,
		message: "Too many checks for this provider. Try again in a minute.",
	},
	invalid: { status: 400, message: "Enter a valid API key." },
	busy: {
		status: 409,
		message: "A key check for this provider is in progress. Try again when it finishes.",
	},
	superseded: {
		status: 409,
		message: "The saved connection changed while this check was in progress.",
	},
	"storage-repair": {
		status: 409,
		message: providerStorageRepairMessage,
	},
	"storage-unavailable": {
		status: 503,
		message:
			"Siluet could not update the saved connection. Check access to the installation directory and try again.",
	},
} as const;

async function changeConnection(
	{ locals, params, request }: RequestEvent<{ provider: string }>,
	operation: "connect" | "remove",
) {
	// The route names the provider; a form that names another one is refused.
	const provider = providerIds.find((id) => id === params.provider);
	if (!provider) error(404, "Not Found");
	const data = await request.formData();
	if (data.has("provider") && data.get("provider") !== provider)
		error(400, "This form belongs to another provider. Reload Settings and try again.");
	const warningSeen = data.get("jobWarning") === "seen";
	if (!warningSeen && (await locals.studio.jobs.needsCredential(provider))) {
		return fail(409, {
			provider,
			outcome: "job-warning" as const,
			message: messages["job-warning"].message,
		});
	}
	const connections = locals.studio.providers;
	const outcome =
		operation === "connect"
			? await connections.connect(provider, data.get("key"), warningSeen)
			: await connections.remove(provider, warningSeen);
	const result = messages[outcome];
	const feedback = { provider, outcome, message: result.message };
	return "status" in result ? fail(result.status, feedback) : feedback;
}

export const actions = {
	connect: (event) => changeConnection(event, "connect"),
	remove: (event) => changeConnection(event, "remove"),
} satisfies Actions;
