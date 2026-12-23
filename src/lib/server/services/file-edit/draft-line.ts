import { type ProviderId, providerIds } from "../../../shared/providers/connections";
import { type CopyKey, draftAssignments } from "../../db/draft-batch";
import { draftAuthorizer } from "../../db/draft-copy";
import { draftLineMembers, draftQueue, draftStarted } from "../../db/draft-dispatch";
import { fileAttemptStore } from "../../db/file-attempt";
import { hasModelHandoff, type ImageJob, imageJobStore } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { nanoBindingPrefix } from "../../db/nano-continuation";
import { providerStore } from "../../db/provider-store";
import { createPoyoImage } from "../../providers/poyo/image";
import { copyRecorder, recordCopyLine } from "../diagnostics/copy-events";
import { awaitNanoRead, type NanoReadWait } from "../queue/nano-dispatch";
import type { fileDispatcher } from "./dispatch";
import type { createDraftBatches } from "./draft-batches";
import type { createDraftClaims } from "./draft-claim";
import { createDraftDispatch } from "./draft-dispatch";
import { createDraftHandoff, type DraftHandoff } from "./draft-handoff";
import { createDraftSender } from "./draft-sender";
import { UploadHoldWriteError } from "./upload-attempts";
import { createUploadProgress } from "./upload-progress";

type Claims = ReturnType<typeof createDraftClaims>;
type Transfer = NonNullable<Awaited<ReturnType<Claims["transfer"]>>>;

/** One coordinator per runtime. Register the captured input once the claim
 * commits. A wake runs admission and cleanup only, never waits for a POST. */
export function createDraftLine(
	db: Installation,
	owner: string,
	batches: ReturnType<typeof createDraftBatches>,
	claims: Claims,
	schedule: (job: ImageJob) => void,
	options: Parameters<typeof fileDispatcher>[3] = {},
) {
	const {
		now = Date.now,
		record = () => {},
		balance = createPoyoImage().balance,
		progress = createUploadProgress(),
	} = options;
	const stopping = new AbortController();
	const signal = options.shutdown
		? AbortSignal.any([options.shutdown, stopping.signal])
		: stopping.signal;
	const jobs = imageJobStore(db);
	const attempts = fileAttemptStore(db, owner);
	const members = new Map<string, DraftHandoff>();
	const uploadReady = new WeakSet<DraftHandoff>();
	// A receipt can outlive its initiator. Retain the grant's redaction state only
	// while the numbered copy belongs to an open batch or a live member.
	const receipts = new WeakMap<Readonly<CopyKey>, ReturnType<typeof copyRecorder>>();
	const failures = new Map<string, { key?: CopyKey; hold?: UploadHoldWriteError["end"] }>();
	const running = new Map<string, Promise<void>>();
	const slots = new Set<ProviderId>();
	const releases = new Set<string>();
	const dispatch = createDraftDispatch(db, owner, batches, claims, now, {
		cancelled: (actor, key) => recordCopyLine(record, actor, key, "upload.failed"),
		expired,
		changed: () => {
			void wake();
		},
	});
	const handoff = createDraftHandoff(db, owner, batches, { ...options, balance, shutdown: signal });
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: Promise<void> | undefined;
	let checking: Promise<void> | undefined;
	let checked: { key: CopyKey; transfer: Transfer; valid: boolean } | undefined;
	let changed = false;

	function run(job: string, task: () => Promise<void>, key?: CopyKey) {
		const work = task()
			.catch((error) => {
				failures.set(job, {
					key,
					hold: error instanceof UploadHoldWriteError ? error.end : undefined,
				});
			})
			.finally(() => {
				running.delete(job);
				void wake();
			});
		running.set(job, work);
	}

	// A local error can leave a committed attempt or handoff without its
	// receipt. Only retry settlement. Never enter either transport again.
	async function recover(job: string, key?: CopyKey, hold?: UploadHoldWriteError["end"]) {
		if (key) {
			const assignment = await db.use((tx) => draftAssignments(tx, job));
			const grant = assignment.find(
				(s) => s.position === key.file && s.granted_to === job && s.copy === key.copy,
			);
			if (grant && grant.settled_at === null) {
				const marker =
					grant.attempt_start === null
						? undefined
						: { ...key, sequence: grant.sequence, start: grant.attempt_start };
				await dispatch.stopTransfer(key, marker, hold ?? { stop: "interrupted" }, false);
			}
			await claims.settle(key);
			return;
		}
		const row = await jobs.get(job);
		// If persisting the closing observation failed, close without a
		// comparison. Retrying the read would compare a different interval.
		if (row?.state === "rejected" && row.wallet_open && row.wallet_finish_by !== null)
			await jobs.finishWallet(job, null, now(), owner);
		if (row?.state !== "submitting") return;
		if (row.file_phase === "editing") {
			const unknown = await jobs.recordSubmission(job, { kind: "unknown" }, now(), 0, 0, owner);
			if (unknown) schedule(unknown);
		} else await dispatch.reconcile({ kind: "stop", job, reason: "interrupted" });
	}

	async function upload(member: DraftHandoff, key: CopyKey, transfer: Transfer) {
		const {
			job,
			draft: { provider, model, operation },
		} = member;
		slots.add(provider);
		try {
			const sink = copyRecorder(
				record,
				{ id: job, provider, model, operation, contract: member.draft.contract },
				key,
			);
			const send = createDraftSender(db, owner, dispatch, batches, {
				...options,
				signal,
				progress,
				record(event) {
					sink(event);
					if (event.type === "upload.succeeded") {
						const assigned = batches.copyKey(key);
						if (assigned) receipts.set(assigned, sink);
					}
				},
				onFirstGrant: async () => {
					if (provider === "poyo" && (await attempts.canPrepare(job)) && !signal.aborted)
						await jobs.recordBefore(job, await balance(member.key).catch(() => null), now());
				},
			});
			await send(member, key, transfer);
		} finally {
			transfer.held.releaseBuffer();
			slots.delete(provider);
		}
	}

	function expired(key: CopyKey) {
		const assigned = batches.copyKey(key);
		if (!assigned) return;
		const sink = receipts.get(assigned);
		receipts.delete(assigned);
		sink?.({
			type: "upload.failed",
			ids: { request: crypto.randomUUID() },
			http: null,
			attempt: null,
			detail: { reason: "expired" },
		});
	}

	async function finish(member: DraftHandoff) {
		const { job } = member;
		const row = await jobs.get(job);
		// Expiry can also win during the final handoff, outside reconciliation.
		// A member has one stop reason even if several receipts expired together.
		if (row?.file_stop === "expired-link") {
			const slots = await db.use((tx) => draftAssignments(tx, job));
			for (const { batch_id, file, copy, expires_at } of slots)
				if (
					file === row.file_stop_slot ||
					(expires_at !== null &&
						row.phase_changed_at !== null &&
						expires_at <= row.phase_changed_at)
				)
					expired({ batch: batch_id, file, copy });
		}
		if (row?.state === "rejected" && row.wallet_open && row.wallet_finish_by !== null) {
			const allowed = !signal.aborted && (await jobs.canReadFileWallet(job, owner, now()));
			const after = allowed && !signal.aborted ? await balance(member.key).catch(() => null) : null;
			await jobs.finishWallet(job, after, now(), owner);
		}
		members.delete(job);
		releases.add(job);
	}

	async function advance() {
		clearTimeout(timer);
		for (const [job, { key, hold }] of failures) {
			await recover(job, key, hold);
			failures.delete(job);
		}
		for (const id of releases) {
			if (await dispatch.release(id)) releases.delete(id);
		}
		if (signal.aborted && running.size) return;
		const result = checked;
		checked = undefined;
		const changes = await dispatch.reconcile(
			signal.aborted
				? { kind: "shutdown" }
				: result && !result.valid
					? { kind: "stage-changed", key: result.key }
					: undefined,
		);
		const rows = await db.use((tx) => draftLineMembers(tx, owner));
		for (const { job, stopped, ready } of rows) {
			const member = members.get(job);
			if (!member && stopped && stopping.signal.aborted) {
				// Final drain can see a committed claim before registration.
				await dispatch.release(job);
				continue;
			}
			if (!member || running.has(job) || failures.has(job)) continue;
			if (stopped) {
				run(job, () => finish(member));
			} else if (ready && !signal.aborted) {
				run(job, async () => {
					const result = await handoff(member);
					if (result && hasModelHandoff(result)) schedule(result);
				});
			}
		}
		if (!signal.aborted)
			await grantHeads(
				changes.nextDeadline ?? Infinity,
				result?.valid ? result.transfer : undefined,
			);
	}

	// Flash has one streamed source. Hash its pin outside the wake loop and
	// database, then use the result only on the next admission pass.
	async function verify(key: CopyKey, transfer: Transfer) {
		const { held, index } = transfer;
		let valid = false;
		try {
			valid = (await held.check?.(index)) === null;
		} catch {
			// A failed read cannot authorize a grant.
		}
		if (!signal.aborted) checked = { key, transfer, valid };
	}

	// Respect the durable claim order among providers whose slot and
	// submit gate are open. Streamed entries never contend for the buffer.
	async function grantHeads(next: number, verified?: Transfer) {
		const blocked = await attempts.restoreHolds(now());
		const heads = new Set<ProviderId>();
		let waiting = false;
		for (const key of await db.use((tx) => draftQueue(tx, owner))) {
			const { provider, until } = key;
			if (slots.has(provider) || heads.has(provider)) continue;
			heads.add(provider);
			if (blocked.has(provider) || until > now()) {
				next = Math.min(next, blocked.has(provider) ? now() + 1000 : until);
				continue;
			}
			// Do not reserve a provider slot or a buffer across a parent status read.
			// The earliest live authorizer can change while the original member leaves.
			const author =
				provider === "toapis" ? await db.use((tx) => draftAuthorizer(tx, owner, key)) : undefined;
			const candidate = author && members.get(author.id);
			const nano = candidate?.live.nano;
			if (author && candidate && (nano || author.binding?.startsWith(nanoBindingPrefix))) {
				if (running.has(author.id)) continue;
				if (!nano || nano.id !== author.id || !author.binding?.startsWith(nanoBindingPrefix)) {
					await dispatch.reconcile({
						kind: "stop",
						job: author.id,
						reason: "continuation-unconfirmed",
					});
					continue;
				}
				if (!uploadReady.has(candidate)) {
					run(author.id, async () => {
						const assigned = await db.use((tx) => draftAssignments(tx, author.id));
						const deadline = Math.min(...assigned.map((slot) => slot.expires_at ?? Infinity));
						const stopped = await nano.preflight(signal, deadline);
						if (stopped?.reason === "continuation-unconfirmed" && now() >= deadline) {
							// Reconcile the expired copy and attribute the stop to its slot.
							await dispatch.reconcile();
							return;
						}
						if (!stopped) {
							uploadReady.add(candidate);
							return;
						}
						await dispatch.reconcile({
							kind: "stop",
							job: author.id,
							reason: {
								reason: stopped.reason,
								file: null,
								phase: "unsent",
								detail: { until: stopped.until },
							},
						});
					});
					continue;
				}
			}
			const transfer = await claims.transfer(key);
			if (signal.aborted) return;
			if (
				transfer?.verifyBeforeGrant &&
				(verified?.held !== transfer.held || verified.index !== transfer.index)
			) {
				if (!checking && !checked)
					checking = verify(key, transfer).finally(() => {
						checking = undefined;
						void wake();
					});
				continue;
			}
			if (!transfer || (transfer.held.bufferBytes > 0 && (waiting || !transfer.held.tryBuffer()))) {
				waiting = true;
				continue;
			}
			let granted = false;
			let reader: NanoReadWait | undefined;
			try {
				const { grantedTo } = await dispatch.reconcile(
					{
						kind: "grant",
						key,
						registered: (job) =>
							!signal.aborted &&
							!reader &&
							members.has(job) &&
							!running.has(job) &&
							(provider !== "toapis" || (job === author?.id && candidate === members.get(job))),
					},
					nano && author
						? async (tx) => {
								const allowed = await nano.allowed(tx);
								if (!allowed) return { job: author.id, reason: "continuation-unconfirmed" };
								if (allowed !== true) reader = allowed;
							}
						: undefined,
				);
				// Keep the head in its FIFO position. Release the buffer and let the other provider run.
				if (reader && author) {
					const pending = reader;
					run(author.id, async () => {
						if (!(await awaitNanoRead(pending, now, signal)) && !signal.aborted)
							await dispatch.reconcile({
								kind: "stop",
								job: author.id,
								reason: "continuation-unconfirmed",
							});
					});
					continue;
				}
				const member = grantedTo && members.get(grantedTo);
				if (!member) {
					waiting ||= transfer.held.bufferBytes > 0;
					next = Math.min(next, now() + 1000);
					continue;
				}
				granted = true;
				run(member.job, () => upload(member, key, transfer), key);
			} finally {
				if (!granted) transfer.held.releaseBuffer();
			}
		}
		if (Number.isFinite(next) && !signal.aborted)
			timer = setTimeout(wake, Math.min(2_147_483_647, Math.max(1, next - now()))).unref();
	}

	function wake() {
		changed = true;
		if (pending) return pending;
		pending = Promise.resolve().then(async () => {
			while (changed) {
				changed = false;
				await advance();
			}
		});
		const done = () => {
			pending = undefined;
			if (changed) void wake();
		};
		void pending.then(done, () => {
			done();
			if (!signal.aborted && !pending) timer = setTimeout(wake, 1000).unref();
		});
		return pending;
	}

	signal.addEventListener("abort", wake, { once: true });
	return {
		async add(input: DraftHandoff) {
			if (members.has(input.job) || stopping.signal.aborted) return;
			members.set(input.job, { ...input });
			await wake().catch(() => {});
		},
		wake,
		async leave(job: string) {
			if (signal.aborted) return "closing" as const;
			const result = await dispatch.reconcile({ kind: "stop", job, reason: "cancelled" });
			await wake().catch(() => {});
			if (result.stopped.includes(job)) return "left" as const;
			const prior = await db.use((tx) => draftStarted(tx, owner, job));
			return prior ? ("started" as const) : ("unavailable" as const);
		},
		async credentialsChanged() {
			const store = providerStore(db);
			// A text-only batch or an unclaimed Review never enters this line.
			for (const provider of providerIds) {
				const current = await store.revision(provider);
				await db.use(async () => batches.closeOlderCredentials(provider, current));
			}
			await wake();
		},
		commitUnreadable: dispatch.commitUnreadable,
		async close() {
			stopping.abort();
			void wake();
			while (pending || checking || running.size)
				await Promise.allSettled([pending, checking, ...running.values()]);
			checked = undefined;
			members.clear();
			batches.shutdown();
			await claims.close();
		},
	};
}
