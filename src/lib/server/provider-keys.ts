import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import {
	type ProviderConnectionStatus,
	type ProviderId,
	providerIds,
} from "../../shared/providers/connections";
import {
	legacyToapisOrigin,
	type ToapisOrigin,
	toapisOrigin,
} from "../../shared/providers/toapis-origin";
import type { CredentialAccess } from "./image-credential-access";
import {
	type JobCredentialScope,
	jobCredentialAccess,
	jobsNeedCredential,
	legacyToapisJobCount,
} from "./image-job-store";
import type { Installation, InstallationTransaction } from "./installation";
import { issueGeneration, recordSnapshot } from "./inventory-store";
import { clearRefusals } from "./model-refusal";
import {
	type KeyRead,
	ProviderKeyPolicyError,
	prepareProviderKey,
	readProviderKey,
	TemporaryProviderKeyError,
} from "./provider-key";
import { extensionEnabled } from "./runtime-installation";
import { legacyToapisSlot, toapisCredentialPrefix } from "./toapis-credential";

const algorithm = "aes-256-gcm";
const nonceSize = 12;
const tagSize = 16;

function associatedData(
	id: ProviderId,
	revision: number,
	verifiedAt: number,
	seedream: boolean,
	origin?: ToapisOrigin,
) {
	if (origin === toapisOrigin) {
		return Buffer.from(
			JSON.stringify(["siluet-provider-credential-v2", id, revision, verifiedAt, seedream, origin]),
		);
	}
	return Buffer.from(
		JSON.stringify(["siluet-provider-credential-v1", id, revision, verifiedAt, seedream]),
	);
}

// Only unprefixed v1 ciphertext can authenticate for historical reads. Never retry
// decryption under a different origin when the version marker or tag is damaged.
function binding(id: ProviderId, ciphertext: string): { origin?: ToapisOrigin; encoded: string } {
	if (id !== "toapis") return { encoded: ciphertext };
	if (ciphertext.startsWith(toapisCredentialPrefix))
		return { origin: toapisOrigin, encoded: ciphertext.slice(toapisCredentialPrefix.length) };
	if (ciphertext.includes(":")) throw new Error("Unknown credential binding.");
	return { origin: legacyToapisOrigin, encoded: ciphertext };
}

function encrypt(key: Buffer, credential: string, data: Buffer) {
	const nonce = randomBytes(nonceSize);
	const cipher = createCipheriv(algorithm, key, nonce, { authTagLength: tagSize });
	cipher.setAAD(data);
	const ciphertext = Buffer.concat([cipher.update(credential, "utf8"), cipher.final()]);
	return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function decrypt(key: Buffer, { origin, encoded }: ReturnType<typeof binding>, data: Buffer) {
	const payload = Buffer.from(encoded, "base64");
	if (payload.length <= nonceSize + tagSize || (origin && payload.toString("base64") !== encoded))
		throw new Error("Invalid stored credential.");
	const decipher = createDecipheriv(algorithm, key, payload.subarray(0, nonceSize), {
		authTagLength: tagSize,
	});
	decipher.setAAD(data);
	decipher.setAuthTag(payload.subarray(nonceSize, nonceSize + tagSize));
	const clear = decipher.update(payload.subarray(nonceSize + tagSize));
	try {
		decipher.final();
		return clear;
	} catch (error) {
		clear.fill(0);
		throw error;
	}
}

function allowsCredential(access: CredentialAccess, provider: ProviderId, seedream: boolean) {
	if (access === "poyo-balance") return provider === "poyo";
	// Any readable ToAPIs key: the inventory snapshot, not the key, says what it may queue.
	if (access === "toapis-video" || access === "toapis-image") return provider === "toapis";
	return seedream;
}

// Read the warning and revision together. Only the original unprefixed slot
// requires confirmation, even when none of its jobs still needs the key.
async function toapisConnection(
	extensionTrial: boolean,
	db: Pick<InstallationTransaction, "get">,
): Promise<{ revision: number; legacyJobs?: number }> {
	const row = await db.get<{ revision: number; legacyJobs: number | null }>(sql`SELECT revision,
		CASE WHEN ${legacyToapisSlot}
			THEN ${legacyToapisJobCount(Date.now(), extensionTrial)} END AS legacyJobs
		FROM provider_credential WHERE provider='toapis'`);
	if (!row) throw new Error("Missing provider credential slot.");
	return row.legacyJobs === null
		? { revision: row.revision }
		: { revision: row.revision, legacyJobs: row.legacyJobs };
}

type CredentialConnection = Pick<InstallationTransaction, "get">;

// Read the credential once. A database error must escape before deciding whether
// a verified replacement can displace an existing file.
async function withCredential<T>(
	{ directory, use }: Installation,
	{
		connection,
		id,
		expectedRevision,
		access,
		purpose,
		read,
	}: {
		connection: CredentialConnection | undefined;
		id: ProviderId;
		expectedRevision: number | undefined;
		access: CredentialAccess;
		purpose: "job" | undefined;
		read?: KeyRead;
	},
	accept: (clear: Buffer, revision: number, origin?: ToapisOrigin) => T,
): Promise<T | null> {
	if (purpose === "job" && expectedRevision === undefined) return null;
	const load = (db: CredentialConnection) =>
		db.get<{ revision: number; verified_at: number; ciphertext: string; seedream: number }>(
			sql`SELECT revision, verified_at, ciphertext, seedream FROM provider_credential
				    WHERE provider=${id} AND ciphertext IS NOT NULL`,
		);
	const row = await (connection ? load(connection) : use(load));
	if (
		!row ||
		!allowsCredential(access, id, row.seedream === 1) ||
		(expectedRevision !== undefined && expectedRevision !== row.revision)
	)
		return null;
	try {
		const bound = binding(id, row.ciphertext);
		const { origin } = bound;
		if (origin === legacyToapisOrigin && purpose !== "job") return null;
		if (read === "pair-replacement" && origin !== toapisOrigin) return null;
		const key = await readProviderKey(directory, read);
		if (!key) return null;
		try {
			const clear = decrypt(
				key,
				bound,
				associatedData(id, row.revision, row.verified_at, row.seedream === 1, origin),
			);
			try {
				return accept(clear, row.revision, origin);
			} finally {
				clear.fill(0);
			}
		} finally {
			key.fill(0);
		}
	} catch (error) {
		if (read && error instanceof TemporaryProviderKeyError) throw error;
		return null;
	}
}

export function pairReplacementReader(installation: Installation) {
	return async (job: JobCredentialScope, tx: InstallationTransaction) => {
		if (job.provider !== "toapis" || jobCredentialAccess(job) !== "toapis-video") return false;
		return (
			(await withCredential(
				installation,
				{
					connection: tx,
					id: "toapis",
					expectedRevision: job.revision,
					access: "toapis-video",
					purpose: "job",
					read: "pair-replacement",
				},
				(clear) => clear.length > 0,
			)) === true
		);
	};
}

export function providerStore(installation: Installation) {
	const { directory, use } = installation;
	const revisionQuery = (id: ProviderId) =>
		sql`SELECT revision FROM provider_credential WHERE provider=${id}`;
	const verified = new Map<ProviderId, string>();
	async function inspectConnections() {
		const revisions = {
			seedream: new Map<ProviderId, number>(),
			"poyo-balance": new Map<ProviderId, number>(),
			"toapis-video": new Map<ProviderId, number>(),
			"toapis-image": new Map<ProviderId, number>(),
		};
		const rows = await use((db) =>
			db.all<{
				provider: ProviderId;
				revision: number;
				ciphertext: string;
				verified_at: number;
				seedream: number;
			}>(sql`SELECT provider, revision, ciphertext, verified_at, seedream
				FROM provider_credential WHERE ciphertext IS NOT NULL`),
		);

		let key: Buffer | null;
		try {
			key = await readProviderKey(directory);
		} catch (error) {
			if (!(error instanceof ProviderKeyPolicyError)) throw error;
			const statuses = providerIds.map<ProviderConnectionStatus>((id) => ({
				id,
				state: "repair",
				hasCredential: rows.some((row) => row.provider === id),
			}));
			return { statuses, revisions };
		}

		const statuses = providerIds.map<ProviderConnectionStatus>((id) => {
			const row = rows.find((row) => row.provider === id);
			if (!row) return { id, state: "disconnected" };
			const verifiedAt = row.verified_at;
			const seedream = row.seedream === 1;
			try {
				if (key) {
					const bound = binding(id, row.ciphertext);
					const { origin } = bound;
					const data = associatedData(id, row.revision, verifiedAt, seedream, origin);
					// Only reuse a successful authentication for the exact key, metadata and ciphertext.
					const fingerprint = createHmac("sha256", key)
						.update(data)
						.update(row.ciphertext)
						.digest("hex");
					if (verified.get(id) !== fingerprint) {
						decrypt(key, bound, data).fill(0);
						verified.set(id, fingerprint);
					}
					if (seedream) revisions.seedream.set(id, row.revision);
					if (id === "poyo") revisions["poyo-balance"].set(id, row.revision);
					if (id === "toapis") {
						revisions["toapis-video"].set(id, row.revision);
						revisions["toapis-image"].set(id, row.revision);
						if (origin === legacyToapisOrigin) return { id, state: "reconnect" };
					}
					return { id, state: "connected", verifiedAt, seedream };
				}
			} catch {
				// The credential is unreadable. Retain its row until reconnect or removal.
			}
			return { id, state: "reconnect" };
		});
		return { statuses, revisions };
	}

	return {
		toapisConnection: () => use((db) => toapisConnection(extensionEnabled(installation), db)),
		revision(id: ProviderId) {
			return use(async (db) => {
				const row = await db.get<{ revision: number }>(revisionQuery(id));
				if (!row) throw new Error("Missing provider credential slot.");
				return row.revision;
			});
		},
		async credential(
			id: ProviderId,
			expectedRevision?: number,
			access: CredentialAccess = "seedream",
			purpose?: "job",
			// A caller already holding the installation connection must not wait on itself.
			connection?: Pick<InstallationTransaction, "get">,
		): Promise<{ revision: number; key: string; origin?: ToapisOrigin } | null> {
			return withCredential(
				installation,
				{ connection, id, expectedRevision, access, purpose },
				(clear, revision, origin) => ({
					revision,
					key: clear.toString("utf8"),
					...(purpose === "job" && origin ? { origin } : {}),
				}),
			);
		},
		async checkKeyStorage() {
			await readProviderKey(directory);
		},
		async statuses() {
			return (await inspectConnections()).statuses;
		},
		async jobReadability() {
			const { revisions } = await inspectConnections();
			return (job: JobCredentialScope) =>
				revisions[jobCredentialAccess(job)].get(job.provider) === job.revision;
		},
		async save(
			id: ProviderId,
			credential: string,
			verifiedAt: number,
			seedream: boolean,
			expectedRevision: number,
			guardActiveJobs = false,
			/** The image listing a ToAPIs Connect read, recorded as the new revision's snapshot. */
			models?: readonly string[],
			confirmedLegacyJobs?: number,
		) {
			for (let attempt = 0; attempt < 2; attempt++) {
				const prepared = await prepareProviderKey(directory);
				try {
					const saved = await use((db) =>
						db.transaction(
							async (tx) => {
								// Removal and replacement advance the revision, including across handles.
								const row =
									id === "toapis"
										? await toapisConnection(extensionEnabled(installation), tx)
										: await tx.get<{ revision: number; legacyJobs?: undefined }>(revisionQuery(id));
								if (row?.revision !== expectedRevision) return false;
								if (row.legacyJobs !== confirmedLegacyJobs) return "job-warning" as const;
								if (row.legacyJobs !== undefined && !models) return false;
								if (
									guardActiveJobs &&
									(await tx.get(
										sql`SELECT 1 WHERE ${jobsNeedCredential(id, verifiedAt, extensionEnabled(installation))}`,
									))
								)
									return "job-warning" as const;
								if (!(await prepared.publishIfCurrent())) return null;
								const revision = expectedRevision + 1;
								const origin = id === "toapis" ? toapisOrigin : undefined;
								const ciphertext =
									(origin ? toapisCredentialPrefix : "") +
									encrypt(
										prepared.key,
										credential,
										associatedData(id, revision, verifiedAt, seedream, origin),
									);
								await tx.run(sql`UPDATE provider_credential SET revision=${revision}, ciphertext=${ciphertext},
									verified_at=${verifiedAt}, seedream=${Number(seedream)} WHERE provider=${id}`);
								// A new key revision clears the refusals recorded against the old one.
								await clearRefusals(tx, id, revision);
								if (id === "toapis" && models) {
									const recorded = await recordSnapshot(tx, {
										origin: toapisOrigin,
										scope: "image",
										revision,
										generation: await issueGeneration(tx, toapisOrigin, "image"),
										checkedAt: verifiedAt,
										result: { outcome: "succeeded", models },
									});
									if (!recorded) throw new Error("Unable to save the verified image inventory.");
								}
								return true;
							},
							{ behavior: "immediate" },
						),
					);
					if (saved !== null) return saved;
				} finally {
					await prepared.discard();
				}
			}
			throw new Error("The provider key changed during both save attempts.");
		},
		remove(id: ProviderId, guardActiveJobs = false, now = Date.now()) {
			const guard = guardActiveJobs
				? sql`AND NOT ${jobsNeedCredential(id, now, extensionEnabled(installation))}`
				: sql``;
			return use((db) =>
				db.transaction(
					async (tx) => {
						const changed =
							await tx.get(sql`UPDATE provider_credential SET revision=revision+1, ciphertext=NULL,
							verified_at=NULL, seedream=NULL WHERE provider=${id} ${guard} RETURNING revision`);
						if (!changed) return "job-warning" as const;
						// No refusal outlives the key it was recorded against.
						await tx.run(sql`DELETE FROM model_refusal WHERE provider=${id}`);
					},
					{ behavior: "immediate" },
				),
			);
		},
	};
}
