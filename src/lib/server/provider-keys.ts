import { sql } from "drizzle-orm";
import type { Driver } from "../core/driver";
import type { Diagnostics } from "./diagnostics";
import { type Network, network } from "./net/network";
import { createProviderFetch } from "./net/provider-fetch";
import type { Storage } from "./storage/storage";

const checkMs = 20_000;
const checksPerMinute = 5;

type Row = { revision: number; sealed: string | null; checkedAt: number | null };
export type ProviderStatus = {
	id: string;
	name: string;
	/** `unreadable`: a key is stored but does not open, so it must be entered again. */
	state: "disconnected" | "connected" | "unreadable";
	/** When the provider last accepted the key. */
	checkedAt: number | null;
};
export type KeyOutcome =
	| "connected"
	| "valid"
	| "removed"
	| "malformed"
	| "invalid"
	| "unreachable"
	| "busy"
	| "throttled"
	| "changed"
	| "missing";

/** The owner's provider keys: checked before they are saved, and stored encrypted. */
export function createProviderKeys(
	storage: Storage,
	drivers: readonly Driver[],
	diagnostics: Diagnostics,
	{
		signal,
		network: net = network,
		now = Date.now,
	}: { signal?: AbortSignal; network?: Network; now?: () => number } = {},
) {
	const checking = new Set<string>();
	const checks = new Map<string, number[]>();

	const read = (id: string) =>
		storage.use(
			async (db) =>
				(await db.get<Row>(
					sql`SELECT revision, sealed, checked_at AS checkedAt FROM provider_key WHERE provider=${id}`,
				)) ?? { revision: 0, sealed: null, checkedAt: null },
		);
	const unseal = (id: string, { revision, sealed }: Row) =>
		sealed && storage.secrets.open("provider-key", [id, revision], sealed);

	/** Ask the provider about a key. One check at a time, and only a few each minute. */
	async function check(driver: Driver, key: string) {
		if (checking.has(driver.id)) return "busy" as const;
		const recent = (checks.get(driver.id) ?? []).filter((at) => at > now() - 60_000);
		if (recent.length >= checksPerMinute) return "throttled" as const;
		checks.set(driver.id, [...recent, now()]);
		checking.add(driver.id);
		try {
			const deadline = AbortSignal.timeout(checkMs);
			const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
			const outcome = await driver
				.checkKey({
					key,
					signal: stop,
					fetch: createProviderFetch({
						network: net,
						signal: stop,
						onExchange: (exchange) => diagnostics.recordExchange(driver, exchange),
					}),
				})
				.catch(() => "unreachable" as const);
			if (outcome === "valid") return outcome;
			diagnostics.record({
				level: "warning",
				type: "provider.key-check",
				message:
					outcome === "invalid"
						? `${driver.name} did not accept the API key.`
						: `Siluet could not check the ${driver.name} API key.`,
				provider: driver.id,
			});
			return outcome;
		} finally {
			checking.delete(driver.id);
		}
	}

	return {
		statuses: (): Promise<ProviderStatus[]> =>
			Promise.all(
				drivers.map(async ({ id, name }) => {
					const row = await read(id);
					const state = !row.sealed
						? "disconnected"
						: unseal(id, row) === null
							? "unreadable"
							: "connected";
					return { id, name, state, checkedAt: row.checkedAt } as const;
				}),
			),
		/** The stored key and its revision, for requests to the provider. */
		async credential(id: string) {
			const row = await read(id);
			const key = unseal(id, row);
			return key ? { key, revision: row.revision } : null;
		},
		async connect(driver: Driver, value: string): Promise<KeyOutcome> {
			const key = value.trim();
			if (key.length > 1024 || !/^[!-~]+$/.test(key)) return "malformed";
			const { revision } = await read(driver.id);
			const outcome = await check(driver, key);
			if (outcome !== "valid") return outcome;
			const next = revision + 1;
			const sealed = storage.secrets.seal("provider-key", [driver.id, next], key);
			// Saved only if no other tab changed the key during the check.
			const saved = await storage.use((db) =>
				db.get(sql`INSERT INTO provider_key VALUES (${driver.id}, ${next}, ${sealed}, ${now()})
					ON CONFLICT (provider) DO UPDATE SET revision=excluded.revision, sealed=excluded.sealed,
						checked_at=excluded.checked_at WHERE revision=${revision} RETURNING revision`),
			);
			return saved ? "connected" : "changed";
		},
		async check(driver: Driver): Promise<KeyOutcome> {
			const row = await read(driver.id);
			const key = unseal(driver.id, row);
			if (!key) return "missing";
			const outcome = await check(driver, key);
			if (outcome === "valid")
				await storage.use((db) =>
					db.run(sql`UPDATE provider_key SET checked_at=${now()}
						WHERE provider=${driver.id} AND revision=${row.revision}`),
				);
			return outcome;
		},
		async remove(driver: Driver): Promise<KeyOutcome> {
			await storage.use((db) =>
				db.run(sql`UPDATE provider_key SET revision=revision+1, sealed=NULL, checked_at=NULL
					WHERE provider=${driver.id} AND sealed IS NOT NULL`),
			);
			return "removed";
		},
	};
}
export type ProviderKeys = ReturnType<typeof createProviderKeys>;
