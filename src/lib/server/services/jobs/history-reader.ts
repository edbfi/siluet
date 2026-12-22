import { type BatchCursor, historyLimit, type OverviewQuery } from "../../../shared/jobs/history";
import { modelDisplay } from "../../../shared/media-catalog/model-name";
import { type CopyKey, draftCopies, draftCopyMembers, draftMembers } from "../../db/draft-batch";
import {
	assignedFiles,
	copyCount,
	copySummary,
	copyTotals,
	draftSize,
	memberNavigation,
} from "../../db/draft-history";
import type { Installation, StudioDatabase } from "../../db/installation";
import {
	dispatchAnchor,
	dispatchRows,
	type HistoryState,
	historyState,
	overviewPage,
	thumbnails,
} from "../../db/job-overview";
import { resultLinkStore } from "../../db/job-result-links";
import { extensionEnabled } from "../../db/runtime-installation";
import { batchHistory } from "./batch-history";
import { groupTotals } from "./group-totals";
import { type PairPolling, type Readable, selectedJobs } from "./job-snapshot";
import { type PairActivity, pairActivity, pairFileProbe, pairReader } from "./pair-facts";

export function createHistoryReader(
	db: Installation,
	readability: () => Promise<Readable>,
	now: () => number,
	offlinePair?: () => boolean,
	polling?: PairPolling,
) {
	const timed = polling && offlinePair ? { polling, enabled: offlinePair } : undefined;
	const source = crypto.randomUUID();
	const probe = pairFileProbe(db);
	async function read<T>(
		work: (
			tx: StudioDatabase,
			readable: Readable,
			at: number,
			extensionTrial: boolean,
		) => Promise<T>,
	) {
		const readable = await readability();
		// Installation.use serializes the installation's only connection for the
		// full read, including the streaming decimal aggregate.
		return db.use((c) => work(c, readable, now(), extensionEnabled(db)));
	}
	/** Filters and counts share one set of pair facts. Other builds have none and keep their rules. */
	function readLists<T>(
		work: (
			tx: StudioDatabase,
			state: HistoryState,
			readable: Readable,
			at: number,
			extensionTrial: boolean,
		) => Promise<T>,
	) {
		return read(async (tx, readable, at, extensionTrial) => {
			async function build(paired: boolean) {
				const facts =
					timed && paired ? await pairReader(tx, db, readable, at, timed.polling) : undefined;
				const lists = facts && {
					source: `${source} ${facts.listing}`,
					read: facts.read,
					moved: () => probe(tx),
				};
				const state = await historyState(tx, readable, at, extensionTrial, lists);
				return work(tx, state, readable, at, extensionTrial);
			}
			const paired = !!timed?.enabled();
			const result = await build(paired);
			// Pair work can be withdrawn at any await. Drop everything it contributed.
			return paired && !timed?.enabled() ? build(false) : result;
		});
	}
	const pairs = offlinePair && { enabled: offlinePair, polling };
	const results = resultLinkStore(db, now, offlinePair);
	return {
		resultMetadata(ids: readonly string[]) {
			return db.use((tx) => results.metadata(tx, ids));
		},
		pairActivity:
			timed &&
			({
				enabled: timed.enabled,
				read: (tx, since, readable, at) => pairActivity(tx, db, since, readable, at, timed.polling),
			} satisfies PairActivity),
		overview(query: OverviewQuery = {}) {
			return readLists(async (tx, state, readable, at, extensionTrial) => {
				const page = await overviewPage(tx, query, state);
				const jobs = await selectedJobs(
					tx,
					page.items.filter((g) => g.type !== "dispatch").map((g) => g.first),
					readable,
					at,
					extensionTrial,
					pairs,
				);
				const anchors = new Map(jobs.map((job) => [job.id, job]));
				const items = [];
				for (const group of page.items) {
					const { id, started, type } = group;
					const totals = await groupTotals(tx, group, state);
					const base = { id, started, ...totals, thumbnails: await thumbnails(tx, group) };
					if (type === "dispatch") {
						const { batch, ids } = await dispatchRows(tx, id);
						const attempts = await selectedJobs(tx, ids, readable, at, extensionTrial, pairs);
						items.push({
							...base,
							type,
							href: `/jobs#job-${encodeURIComponent(id)}`,
							total: batch.request_count,
							provider: batch.provider,
							modelDisplay: modelDisplay(batch),
							kind: "image" as const,
							dispatch: batchHistory(batch, attempts),
						});
						continue;
					}
					const first = group.first;
					const job = anchors.get(first);
					if (!job) throw Error("Missing Jobs anchor.");
					const href =
						totals.total === 1
							? `/jobs/${encodeURIComponent(first)}`
							: `/jobs/batch/${encodeURIComponent(id)}`;
					items.push({ ...base, type, href, anchor: job });
				}
				return { ...page, items };
			});
		},
		dispatchAnchor(id: string) {
			return db.use((tx) => dispatchAnchor(tx, id));
		},
		detail(id: string) {
			return read(async (tx, readable, at, extensionTrial) => {
				const [job] = await selectedJobs(
					tx,
					[id],
					readable,
					at,
					extensionTrial,
					pairs && { ...pairs, detail: true },
				);
				if (!job || job.batchId) return null;
				return { job, draft: await memberNavigation(tx, id) };
			});
		},
		batch(batch: string, { membersAfter = 0, copiesAfter }: BatchCursor = {}) {
			return readLists(async (tx, state, readable, at, extensionTrial) => {
				if (!(await draftSize(tx, batch))) return null;
				const totals = await groupTotals(tx, { type: "draft", id: batch }, state);
				const { total } = totals;
				const page = await draftMembers(tx, batch, membersAfter);
				const jobs = await selectedJobs(
					tx,
					page.map((m) => m.job_id),
					readable,
					at,
					extensionTrial,
					pairs,
				);
				const byId = new Map(jobs.map((job) => [job.id, job]));
				const members = page.map(({ job_id, position }) => {
					const job = byId.get(job_id);
					if (!job) throw Error("Missing draft member.");
					return { position, job };
				});
				const copyPage = await draftCopies(tx, batch, copiesAfter, 21);
				const more = copyPage.length > historyLimit;
				if (more) copyPage.pop();
				const slots = copyPage.length ? await assignedFiles(tx, [copyPage[0].reserved_by]) : [];
				const copies = [];
				for (const copy of copyPage) {
					const { file } = copy;
					const counts = await copyTotals(tx, { batch, file, copy: copy.copy });
					const positions = slots.find((s) => s.position === file)?.assignment?.positions;
					if (!counts || !positions) throw Error("Missing copy assignment.");
					copies.push({ ...copySummary(copy), positions, ...counts, staged: true as const });
				}
				const last = copies.at(-1);
				return {
					batch,
					...totals,
					members,
					copies,
					totalCopies: await copyCount(tx, batch),
					nextMember:
						membersAfter + members.length < total ? (members.at(-1)?.position ?? null) : null,
					nextCopy: more && last ? { file: last.file, copy: last.copy } : null,
				};
			});
		},
		copyUses(key: CopyKey, after = 0) {
			return db.use((c) =>
				c.transaction(async (tx) => {
					const totals = await copyTotals(tx, key);
					if (!totals) return null;
					const page = await draftCopyMembers(tx, key, after, 21);
					const members = page.slice(0, historyLimit).map((row) => ({
						job: row.job_id,
						position: row.position,
						authorized: !!row.authorized,
						used: !!row.used,
					}));
					return {
						...totals,
						members,
						next: page.length > historyLimit ? page[historyLimit - 1].position : null,
					};
				}),
			);
		},
	};
}
