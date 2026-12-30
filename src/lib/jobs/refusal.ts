import type { Refusal } from "#lib/core/contract.ts";

export async function readRefusal(response: Response): Promise<Refusal> {
	const body = await response.json().catch(() => null);
	return typeof body?.message === "string"
		? body
		: { message: "Siluet could not do this. Try again." };
}
