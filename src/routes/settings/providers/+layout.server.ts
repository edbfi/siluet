import { connectionView } from "#lib/server/services/providers/connection-view.ts";
import type { LayoutServerLoad } from "./$types";

/** Every provider's connection state, for the provider tabs and each provider's General. */
export const load: LayoutServerLoad = async ({ locals }) => {
	const connections = await locals.studio.providers.statuses();
	return {
		providers: await Promise.all(
			connections.map(async (connection) => {
				const neededByJobs = await locals.studio.jobs.needsCredential(connection.id);
				return { ...connection, neededByJobs, view: connectionView(connection, neededByJobs) };
			}),
		),
	};
};
