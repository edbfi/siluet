import { sql } from "drizzle-orm";
import { type Driver, type DriverContext, ProviderError } from "../core/driver";
import type { Diagnostics } from "./diagnostics";
import { type Network, network } from "./net/network";
import { createProviderFetch } from "./net/provider-fetch";
import { takeStart } from "./rate-limits";
import { redact } from "./redact";
import type { Storage } from "./storage/storage";

const checkMs = 20_000;
const checksPerMinute = 5;
const balanceMs = 8000;

type Row = { revision: number; sealed: string | null; checkedAt: number | null };
type ProviderStatus = {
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
	| "unreachable"
	| "busy"
	| "throttled"
	| "changed"
	| "missing"
	/** The provider does not accept the key. This is the reason it gave. */
	| { refused: string };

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

	function contextFor(driver: Driver, key: string, ms: number): DriverContext {
		const deadline = AbortSignal.timeout(ms);
		const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
		return {
			key,
			signal: stop,
			fetch: createProviderFetch({
				network: net,
				signal: stop,
				onExchange: (exchange) => diagnostics.recordExchange(driver, exchange),
			}),
		};
	}

	/** Ask the provider about a key. One check at a time, and only a few each minute. */
	async function check(driver: Driver, key: string) {
		if (checking.has(driver.id)) return "busy" as const;
		const recent = (checks.get(driver.id) ?? []).filter((at) => at > now() - 60_000);
		if (recent.length >= checksPerMinute) return "throttled" as const;
		checks.set(driver.id, [...recent, now()]);
		checking.add(driver.id);
		try {
			await driver.checkKey(contextFor(driver, key, checkMs));
			return "valid" as const;
		} catch (error) {
			const refused = error instanceof ProviderError && error.reason === "unauthorized";
			diagnostics.record({
				level: "warning",
				type: "provider.key-check",
				message: refused
					? `${driver.name} did not accept the API key.`
					: `Siluet could not check the ${driver.name} API key.`,
				provider: driver.id,
			});
			return refused ? { refused: redact(error.message, [key]) } : "unreachable";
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
		/** What the account has left, or null when the provider does not say so now. */
		async balance(driver: Driver) {
			const key = unseal(driver.id, await read(driver.id));
			if (!key || !driver.balance) return null;
			const lane = { provider: driver.id, kind: "status" } as const;
			const start = await storage.transaction((tx) =>
				takeStart(tx, lane, driver.limits.status, now()),
			);
			if (!start.taken) return null;
			return driver.balance(contextFor(driver, key, balanceMs)).catch(() => null);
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
