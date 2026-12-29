import { json } from "@sveltejs/kit";
import { isEnhanceInput } from "#lib/core/enhancer.ts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ locals, request }) => {
	const headers = { "cache-control": "no-store" };
	const input: unknown = await request.json().catch(() => null);
	if (!isEnhanceInput(input))
		return json(
			{ error: "Check the prompt and instructions and try again." },
			{ status: 400, headers },
		);
	return json(await locals.studio.enhancer.request(input, request.signal), { headers });
};
