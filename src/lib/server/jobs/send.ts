import { sql } from "drizzle-orm";
import { jobLimit, type SendReply, type SendRequest } from "../../core/contract";
import type { Driver } from "../../core/driver";
import { readForm } from "../../core/form/fields";
import { attachmentIds, findReserved } from "../../core/form/request";
import { isObject, type JsonObject } from "../../core/json";
import { type ModelKey, type ModelSpec, reservedFor } from "../../core/model";
import type { Estimate } from "../../core/price";
import { isDate } from "../catalog/check";
import type { ProviderKeys } from "../provider-keys";
import { Refused } from "../refused";
import type { Connection, Storage, Transaction } from "../storage/storage";
import { claim } from "./claims";
import { safeOptions } from "./private-text";
import type { Requests } from "./requests";
import { insertJob, list as listOf } from "./table";
import type { Uploads } from "./uploads";
import type { Worker } from "./worker";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isText = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= 300;

/** Check the shape of a request to send. The provider judges the options themselves. */
export function parseSend(value: unknown): SendRequest {
	const wrong = () =>
		new Refused(400, "This request could not be read. Reload the page and try again.");
	if (!isObject(value)) throw wrong();
	const { sendId, model, input, attachments, jobs, estimate, catalogBuiltAt, continues } = value;
	if (typeof sendId !== "string" || !uuid.test(sendId)) throw wrong();
	if (!isObject(model) || !isText(model.provider) || !isText(model.operation) || !isText(model.id))
		throw wrong();
	if (!isObject(input) || !isObject(estimate) || typeof estimate.known !== "boolean") throw wrong();
	if (!isDate(catalogBuiltAt)) throw wrong();
	if (!Array.isArray(attachments) || !attachments.every((id) => typeof id === "string"))
		throw wrong();
	if (continues !== undefined && !isText(continues)) throw wrong();
	if (!Number.isInteger(jobs) || Number(jobs) < 1 || Number(jobs) > jobLimit)
		throw new Refused(400, `Choose between 1 and ${jobLimit} jobs.`);
	const { provider, operation, id } = model as ModelKey;
	return {
		sendId,
		model: { provider, operation, id },
		input,
		attachments: attachments as string[],
		jobs: Number(jobs),
		estimate: estimate as Estimate,
		catalogBuiltAt,
		...(continues === undefined ? {} : { continues }),
	};
}

/** The estimate the user saw. Its text is the catalog's own, so nothing else can get in with it. */
function keptEstimate(estimate: Estimate, spec: ModelSpec): Estimate {
	if (estimate.known) {
		// The price may have changed since, so the page also says what kind of amount it showed.
		const { amount, currency, basis } = estimate;
		const isPrice =
			["credits", "USD"].includes(currency) && ["exact", "maximum", "list"].includes(basis);
		if (isPrice && Number.isFinite(amount) && amount >= 0)
			return { known: true, amount, currency, basis };
	}
	return { known: false, text: spec.price?.text ?? "" };
}

/** Turns one press of Send into its jobs, once. */
export function createSend({
	storage,
	drivers,
	findModel,
	modelName,
	keys,
	requests,
	uploads,
	worker,
	now,
}: {
	storage: Storage;
	drivers: readonly Driver[];
	findModel: (key: ModelKey) => ModelSpec | undefined;
	/** Its name where it stands alone, as on the page of a job. */
	modelName: (spec: ModelSpec) => string;
	keys: Pick<ProviderKeys, "credential">;
	requests: Requests;
	uploads: Uploads;
	worker: Worker;
	now: () => number;
}) {
	const replyTo = async (db: Pick<Connection, "all">, jobs: string[]): Promise<SendReply> => {
		const awaited = await db.all<{ id: string }>(sql`SELECT id FROM attachment
			WHERE state='awaited' AND id IN
				(SELECT attachment FROM job_attachment WHERE job IN (${listOf(jobs)}))`);
		return { jobs, ...(awaited.length ? { awaited: awaited.map(({ id }) => id) } : {}) };
	};
	const earlier = (sendId: string) =>
		storage.use(async (db) => {
			const row = await db.get<{ jobs: string }>(sql`SELECT jobs FROM send WHERE id=${sendId}`);
			return row ? replyTo(db, JSON.parse(row.jobs)) : null;
		});

	/** A file is here, still at the provider, or expected from the page. */
	async function useAttachment(tx: Transaction, id: string, provider: string, revision: number) {
		const known = await tx.get<{ state: string; sha256: string | null }>(
			sql`SELECT state, sha256 FROM attachment WHERE id=${id}`,
		);
		if (!known)
			return tx.run(
				sql`INSERT INTO attachment (id, state, used_at) VALUES (${id}, 'awaited', ${now()})`,
			);
		if (known.state === "removed" && !(await uploads.link(tx, provider, revision, known.sha256)))
			return tx.run(sql`UPDATE attachment SET state='awaited', released_at=NULL, used_at=${now()}
				WHERE id=${id}`);
		return tx.run(sql`UPDATE attachment SET used_at=${now()} WHERE id=${id}`);
	}

	return async function send(request: SendRequest): Promise<SendReply> {
		const { sendId, model, input, jobs, continues } = request;
		const first = await earlier(sendId);
		if (first) return first;

		const spec = findModel(model);
		const driver = drivers.find(({ id }) => id === model.provider);
		if (!spec || !driver)
			throw new Refused(404, "This model is no longer available. Choose another.");
		const reserved = reservedFor(spec, driver.reservedFields);
		const own = findReserved(input, reserved);
		if (own) throw new Refused(400, `Siluet sets ${own} itself. Remove it from the request.`);
		const files = [...new Set(attachmentIds(input))];
		if (files.some((id) => !request.attachments.includes(id)))
			throw new Refused(400, "This request names a file that was not added.");
		if (files.length && !driver.upload) throw new Refused(409, `${driver.name} takes no files.`);
		if (continues && jobs !== 1) throw new Refused(400, "A task can be continued only once.");
		const credential = await keys.credential(driver.id);
		if (!credential) throw new Refused(409, `Add your ${driver.name} key in Settings first.`);

		const createdAt = now();
		const ids = Array.from({ length: jobs }, () => crypto.randomUUID());
		const inputs = new Map<string, JsonObject>(ids.map((id) => [id, input]));
		const reply = await requests.publish(inputs, (kept) =>
			storage.transaction(async (tx) => {
				const added = await tx.get(sql`INSERT INTO send VALUES (${sendId}, ${JSON.stringify(ids)})
					ON CONFLICT (id) DO NOTHING RETURNING id`);
				// The same press arrived twice at once, and the other one made the jobs.
				if (!added) return null;
				for (const id of files) await useAttachment(tx, id, driver.id, credential.revision);
				for (const [position, id] of ids.entries()) {
					await insertJob(tx, {
						id,
						send: sendId,
						position: position + 1,
						batchJobs: jobs,
						provider: driver.id,
						operation: spec.operation,
						model: spec.id,
						title: modelName(spec),
						output: spec.output,
						options: safeOptions(readForm(spec.input, reserved), input),
						estimate: keptEstimate(request.estimate, spec),
						catalogBuiltAt: request.catalogBuiltAt,
						referenceField: spec.referenceField ?? null,
						continues: continues ?? null,
						claimedBy: null,
						keyRevision: credential.revision,
						requestKept: kept ? 1 : 0,
						state: files.length ? "uploading" : "waiting",
						paused: 0,
						attempts: 0,
						message: null,
						notice: null,
						progress: null,
						task: null,
						next: null,
						charge: null,
						createdAt,
						sentAt: null,
						answeredAt: null,
						endedAt: null,
						actAt: createdAt,
						chargeAt: null,
					});
					for (const file of files)
						await tx.run(sql`INSERT INTO job_attachment VALUES (${id}, ${file})`);
				}
				if (continues) await claim(tx, request, ids[0] ?? "");
				return replyTo(tx, ids);
			}),
		);
		if (!reply) {
			for (const id of ids) requests.forget(id);
			await requests.sweep();
			return (await earlier(sendId)) ?? { jobs: [] };
		}
		worker.wake();
		return reply;
	};
}
