import { levels } from "#lib/server/diagnostics.ts";
import { supportReport } from "#lib/server/support-report.ts";
import manifest from "#studio-manifest";
import type { Actions, PageServerLoad } from "./$types";

const eventId = (value: string | null) =>
	value && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : undefined;

export const load: PageServerLoad = async ({ locals, url }) => {
	const { diagnostics, drivers } = locals.studio;
	const query = url.searchParams;
	const level = levels.find((name) => name === query.get("level"));
	const provider = drivers.find(({ id }) => id === query.get("provider"))?.id;
	const selected = eventId(query.get("report"));
	const found = selected ? await diagnostics.read(selected) : null;
	const nameOf = (id: string | null) => drivers.find((driver) => driver.id === id)?.name ?? id;
	const { events, older } = await diagnostics.list({
		level,
		provider,
		before: eventId(query.get("before")),
	});
	return {
		events: events.map((event) => ({ ...event, provider: nameOf(event.provider) })),
		older,
		filters: { level: level ?? "", provider: provider ?? "" },
		levels,
		providers: drivers.map(({ id, name }) => ({ id, name })),
		report: found?.event.provider
			? supportReport(found, nameOf(found.event.provider) ?? "", manifest.version)
			: null,
	};
};

export const actions = {
	clear: async ({ locals }) => {
		await locals.studio.diagnostics.clear();
	},
} satisfies Actions;
