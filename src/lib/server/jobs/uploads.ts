import { sql } from "drizzle-orm";
import { type Driver, ProviderError } from "../../core/driver";
import type { Diagnostics } from "../diagnostics";
import { extensionOf } from "../files/file-type";
import type { Network } from "../net/network";
import { createProviderFetch, uploadBounds } from "../net/provider-fetch";
import { holdStarts, takeStart } from "../rate-limits";
import type { Connection, Storage } from "../storage/storage";
import type { Attachment, Attachments } from "./attachments";
import { createUploadProgress } from "./upload-progress";

/** A link this close to its end could expire before the provider has read the file. */
const marginMs = 10 * 60_000;
/** How long a link is trusted when the provider does not say. */
const unstatedMs = 24 * 60 * 60 * 1000;

/** The limit allows no request before `at`. */
export class Later extends Error {
	constructor(readonly at: number) {
		super("This has to wait.");
	}
}
/** The prepared file is no longer on this computer. */
export class FileGone extends Error {}

type Credential = { key: string; revision: number };

/** Files at a provider. Jobs that send the same bytes with the same key share one upload. */
export function createUploads({
	storage,
	attachments,
	diagnostics,
	network,
	now,
	signal,
}: {
	storage: Storage;
	attachments: Attachments;
	diagnostics: Diagnostics;
	network?: Network;
	now: () => number;
	signal: AbortSignal;
}) {
	const progress = createUploadProgress();
	const running = new Map<string, Promise<string>>();
	const context = (provider: string, sha256: string, revision: number) => [
		provider,
		sha256,
		revision,
	];
	const keyOf = (provider: string, sha256: string) => `${provider} ${sha256}`;

	async function link(
		db: Pick<Connection, "get">,
		provider: string,
		revision: number,
		sha256: string | null,
	) {
		const row = await db.get<{ sealed: string }>(sql`SELECT sealed FROM upload
			WHERE provider=${provider} AND sha256=${sha256} AND key_revision=${revision}
				AND expires_at>${now() + marginMs}`);
		return row && sha256
			? storage.secrets.open("upload-link", context(provider, sha256, revision), row.sealed)
			: null;
	}

	async function send(
		driver: Driver,
		{ key, revision }: Credential,
		file: Attachment,
		job: string,
	) {
		const { upload } = driver;
		if (!upload) throw new ProviderError("refused", `${driver.name} takes no files.`);
		const lane = { provider: driver.id, kind: "upload" } as const;
		const start = await storage.transaction((tx) =>
			takeStart(tx, lane, driver.limits.upload, now()),
		);
		if (!start.taken) throw new Later(start.retryAt);
		// This reads the whole file, so not before the provider may get it.
		await using source = await attachments.open(file);
		if (!source) throw new FileGone();
		const id = keyOf(driver.id, file.sha256);
		// Its own name could say something private.
		const name = `${crypto.randomUUID()}.${extensionOf(file.type)}`;
		const began = performance.now();
		try {
			const { url, expiresAt } = await upload(
				{
					key,
					signal,
					fetch: createProviderFetch({
						bounds: uploadBounds(file.size),
						network,
						signal,
						onSent: progress.start(id, file.size),
						// Where the name is part of the file's public address, a report must not hold it.
						onExchange: ({ path, ...exchange }) =>
							diagnostics.recordExchange(
								driver,
								{ ...exchange, path: path.replace(name, "{file}") },
								job,
							),
					}),
				},
				{
					name,
					type: file.type,
					size: file.size,
					stream: source.stream,
				},
			);
			const sealed = storage.secrets.seal(
				"upload-link",
				context(driver.id, file.sha256, revision),
				url,
			);
			await storage.use((db) =>
				db.run(sql`INSERT INTO upload VALUES (${driver.id}, ${file.sha256}, ${revision}, ${sealed},
						${expiresAt?.getTime() ?? now() + unstatedMs})
					ON CONFLICT (provider, sha256) DO UPDATE SET key_revision=excluded.key_revision,
						sealed=excluded.sealed, expires_at=excluded.expires_at`),
			);
			diagnostics.record({
				level: "info",
				type: "job.upload",
				message: `Sent a file of ${(file.size / 1e6).toFixed(1)} MB to ${driver.name}.`,
				provider: driver.id,
				job,
				detail: { ms: Math.round(performance.now() - began) },
			});
			return url;
		} catch (error) {
			if (error instanceof ProviderError && error.reason === "throttled")
				await storage.transaction((tx) =>
					holdStarts(tx, lane, now() + (error.retryAfterMs ?? driver.limits.upload.perMs)),
				);
			progress.clear(id);
			throw error;
		}
	}

	return {
		link,
		/** Make sure the provider has the file. An upload that is already running is shared. */
		async ensure(driver: Driver, credential: Credential, file: Attachment, job: string) {
			const { revision } = credential;
			if (await storage.use((db) => link(db, driver.id, revision, file.sha256))) return;
			const id = `${keyOf(driver.id, file.sha256)} ${revision}`;
			const upload =
				running.get(id) ?? send(driver, credential, file, job).finally(() => running.delete(id));
			running.set(id, upload);
			await upload;
		},
		/** How far the files of one job have come, for those sent since Siluet started. */
		progress(provider: string, files: Pick<Attachment, "sha256">[]) {
			const parts = files.flatMap(({ sha256 }) => progress.read(keyOf(provider, sha256)) ?? []);
			if (!parts.length) return;
			return {
				sent: parts.reduce((sum, part) => sum + part.sent, 0),
				total: parts.reduce((sum, part) => sum + part.total, 0),
			};
		},
		/** Drop the links nobody can use any more. */
		sweep: () => storage.use((db) => db.run(sql`DELETE FROM upload WHERE expires_at<=${now()}`)),
	};
}
export type Uploads = ReturnType<typeof createUploads>;
