import { error, fail } from "@sveltejs/kit";
import type { SecurityChange } from "#lib/server/owner/access.ts";
import { AccessError } from "#lib/server/owner/errors.ts";
import type { Actions, PageServerLoad } from "./$types";

const copy = {
	changed: "Security updated. Other sessions have been signed out.",
	scan: "Scan the QR code or enter this setup key manually.",
	lastCode:
		"Using the final recovery code leaves your authenticator as the only factor until you generate a new set.",
	add: "Add an authenticator to require a one-time code when you sign in.",
};

const changes: readonly unknown[] = ["enable", "replace", "regenerate", "disable"];
const isChange = (value: unknown): value is SecurityChange => changes.includes(value);

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.session) error(401);
	const resume = url.searchParams.get("resume") ?? undefined;
	return {
		...(await locals.studio.access.security.status(locals.session.digest, resume)),
		offer: url.searchParams.has("offer"),
		copy,
	};
};

export const actions = {
	default: async ({ locals, request, setHeaders }) => {
		const { security } = locals.studio.access;
		const session = locals.session?.digest ?? "";
		const form = await request.formData();
		const field = (name: string) => {
			const value = form.get(name);
			return typeof value === "string" ? value : "";
		};
		const change = form.get("change");
		const proof = field("proof");
		try {
			if (!isChange(change)) throw new AccessError("Choose a Security action.", 400);
			const result = proof
				? await security.activate(session, proof, field("code"))
				: await security.change(change, session, field("password"), field("code"));
			if (result.kind === "candidate") return result;
			// The new bearer travels in a header, which the client removes before the form sees it.
			setHeaders({ "x-siluet-bearer": result.bearer });
			return { kind: result.kind, sessionId: result.sessionId, codes: result.codes };
		} catch (e) {
			if (!(e instanceof AccessError)) throw e;
			// After a wrong code the same setup can be tried again.
			const retry = e.reason === "invalid-code" && (change === "enable" || change === "replace");
			return fail(e.status, {
				kind: "error" as const,
				message: e.message,
				proof: retry ? proof : "",
				action: retry ? change : null,
			});
		}
	},
} satisfies Actions;
