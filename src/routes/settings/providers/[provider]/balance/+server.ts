import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, params }) => {
	const { drivers, providerKeys } = locals.studio;
	const driver = drivers.find(({ id }) => id === params.provider);
	if (!driver) error(404, "This provider is not available.");
	return json(await providerKeys.balance(driver));
};
