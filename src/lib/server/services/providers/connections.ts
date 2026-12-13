import type { ProviderId, ToapisConsent } from "#lib/shared/providers/connections.ts";
import { seedreamProviderNames } from "../../../shared/image-studio/seedream-options";
import { zImageEligible } from "../../../shared/image-studio/z-image";
import { toapisOrigin } from "../../../shared/providers/toapis-origin";
import { ProviderKeyPolicyError } from "../../db/provider-key";
import type { providerStore } from "../../db/provider-store";
import type { ConnectionCheck } from "../../providers/connection-check";

type MutationOutcome =
	| "connected"
	| "job-warning"
	| "removed"
	| "rejected"
	| "unavailable"
	| "rate-limited"
	| "invalid"
	| "busy"
	| "superseded"
	| "storage-repair"
	| "storage-unavailable";

export function createProviderConnections(
	store: Omit<ReturnType<typeof providerStore>, "credential" | "jobReadability">,
	checks: Record<ProviderId, ConnectionCheck>,
	elapsed = () => performance.now(),
) {
	const attempts: Record<ProviderId, number[]> = { poyo: [], toapis: [] };
	const checking = new Set<ProviderId>();
	const { statuses } = store;

	return {
		statuses,
		toapisConnection: store.toapisConnection,
		async imageAvailability() {
			const eligibleProviders: ProviderId[] = [];
			const unavailableProviders: string[] = [];
			const connections = await statuses();
			for (const status of connections) {
				// Any connected ToAPIs key reviews: its inventory snapshot decides Queue.
				if (status.state === "connected" && (status.seedream || status.id === "toapis")) {
					eligibleProviders.push(status.id);
					continue;
				}
				const name = seedreamProviderNames[status.id];
				if (status.state === "disconnected") {
					unavailableProviders.push(`${name} is disconnected.`);
				} else {
					unavailableProviders.push(`Check the ${name} connection in Settings.`);
				}
			}
			return {
				eligibleProviders,
				unavailableProviders,
				zImageConnected: connections.some(zImageEligible),
			};
		},
		async connect(
			provider: ProviderId,
			value: FormDataEntryValue | null,
			warningSeen = false,
			consent?: ToapisConsent,
		): Promise<MutationOutcome> {
			if (typeof value !== "string") return "invalid";
			const key = value.trim();
			if (key.length > 1024 || !/^[!-~]+$/.test(key)) return "invalid";
			if (checking.has(provider)) return "busy";
			checking.add(provider);
			try {
				const now = elapsed();
				const recent = attempts[provider].filter((time) => time > now - 60_000);
				if (recent.length >= 3) return "rate-limited";

				let revision: number;
				if (provider === "toapis") {
					if (consent?.origin !== toapisOrigin) return "superseded";
					const current = await store.toapisConnection();
					if (current.revision !== consent.revision) return "superseded";
					if (current.legacyJobs !== consent.legacyJobs) return "job-warning";
					revision = current.revision;
				} else {
					revision = await store.revision(provider);
				}
				await store.checkKeyStorage();
				attempts[provider] = [...recent, elapsed()];
				const checked = await checks[provider](key);
				if (checked.outcome !== "accepted") return checked.outcome;
				if (provider === "toapis" && !checked.models) return "unavailable";
				const saved = await store.save(
					provider,
					key,
					Date.now(),
					checked.seedream,
					revision,
					!warningSeen,
					checked.models,
					consent?.legacyJobs,
				);
				if (saved === "job-warning") return saved;
				return saved ? "connected" : "superseded";
			} catch (error) {
				return error instanceof ProviderKeyPolicyError ? "storage-repair" : "storage-unavailable";
			} finally {
				checking.delete(provider);
			}
		},
		async remove(provider: ProviderId, warningSeen = false): Promise<MutationOutcome> {
			try {
				return (await store.remove(provider, !warningSeen)) ?? "removed";
			} catch {
				return "storage-unavailable";
			}
		},
	};
}
