import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { klingSeriesSave, klingSetKey } from "../../shared/gallery/kling-image-set";
import {
	claimDraftMember,
	DraftReceiptExpired,
	type DraftSlot,
	draftAssignments,
	draftCopies,
	draftCopyMembers,
	draftMembers,
	draftMembership,
	releaseDraftMember,
	stopDraftMember,
} from "./draft-batch";
import {
	cancelDraftCopy,
	draftBackoff,
	endDraftUpload,
	grantDraftCopy,
	retireDraftCopy,
	startDraftHandoff,
	startDraftUpload,
	stopDraftUpload,
} from "./draft-copy";
import { type DraftCancellation, recoverDraftDispatches } from "./draft-recovery";
import { claimFileSlots, fileAttemptStore } from "./file-attempt";
import { imageJobStore } from "./image-job-store";
import { type Installation, type InstallationTransaction, openInstallation } from "./installation";
import { recordPoyoUploadStart } from "./poyo-upload-window";

let db: Installation;
beforeEach(async () => {
	db = await openInstallation(await createOwnerDirectory());
});
afterEach(async () => {
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

const write = <T>(run: (tx: InstallationTransaction) => Promise<T>) =>
	db.use((c) => c.transaction(run, { behavior: "immediate" }));

const first = { position: 2, file: 2, copy: 1, transfer: "first" } as const;
const repeated = [first, { ...first, position: 4 }];
const shared = repeated.map((slot) => ({ ...slot, transfer: null }));
const key = { batch: "batch", file: 2, copy: 1 };
function claim(
	id: string,
	slots: readonly DraftSlot[] = repeated,
	batch = "batch",
	owner = "runtime",
	now = 60,
) {
	return write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
			VALUES (${id},${id},'poyo',1,'{}','submitting','fixture',10,${slots.length ? "waiting" : null},
			${slots.length ? owner : null},${slots.length ? 4 : null})`);
		return claimDraftMember(tx, owner, id, batch, slots, () => now);
	});
}

test("two fresh claims converge on one numbered copy, including repeated positions", async () => {
	expect(await Promise.all([claim("a"), claim("b")])).toEqual([1, 2]);
	expect(await claim("c", shared)).toBe(3);
	expect(await db.use((tx) => draftMembers(tx, "batch", 0))).toEqual([
		{ job_id: "a", position: 1 },
		{ job_id: "b", position: 2 },
		{ job_id: "c", position: 3 },
	]);
	const copies = await db.use((tx) => draftCopies(tx, "batch"));
	expect(copies).toHaveLength(1);
	expect(copies[0]).toMatchObject({
		file: 2,
		copy: 1,
		reserved_by: "a",
		outcome: "reserved",
		attempts: 0,
	});
	expect(await db.use((tx) => draftCopyMembers(tx, key, 1))).toEqual([
		{ job_id: "b", position: 2, authorized: 1, used: 0 },
		{ job_id: "c", position: 3, authorized: 0, used: 0 },
	]);
	const slots = await db.use((tx) => draftAssignments(tx, "c"));
	expect(slots.map((s) => [s.position, s.file, s.copy, s.authorized, s.used])).toEqual([
		[2, 2, 1, 0, 0],
		[4, 2, 1, 0, 0],
	]);
});

test("Muse Image 2 cannot share one copy across two reference positions", async () => {
	const contract = JSON.stringify({
		v: 1,
		adapter: "toapis-image-v1",
		operationKey: {
			provider: "toapis",
			model: "muse-image-2",
			route: "POST /v1/images/generations",
			operation: "reference-image-edit",
		},
		result: { responseModel: "muse-image-2" },
		references: 4,
	});
	const reserve = (slots: DraftSlot[]) =>
		write(async (tx) => {
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,contract)
				VALUES ('edit','edit','toapis',1,'{}','submitting','muse-image-2','reference-image-edit',10,'waiting','runtime',4,${contract})`);
			return claimDraftMember(tx, "runtime", "edit", "batch", slots, () => 60);
		});
	await expect(reserve(repeated)).rejects.toThrow("Invalid draft claim.");
	expect(await reserve([first, { ...first, position: 4, file: 4 }])).toBe(1);
});

test("a stale, incompatible or unauthorized plan rolls the job and reservations back together", async () => {
	await expect(claim("missing", shared)).rejects.toThrow();
	await expect(
		claim("mixed", [first, { ...first, position: 3, transfer: null }]),
	).rejects.toThrow();
	await expect(claim("bad", [first, { ...first, position: 4, file: 3 }])).rejects.toThrow();
	await claim("a");
	await expect(claim("changed", [first])).rejects.toThrow();
	await expect(claim("fileless", [])).rejects.toThrow();
	await expect(
		claim(
			"next",
			repeated.map((s) => ({ ...s, copy: 2, transfer: "failed" })),
		),
	).rejects.toThrow();
	await expect(claim("other", repeated, "batch", "new")).rejects.toThrow();
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([{ id: "a" }]);
	expect(await claim("b")).toBe(2);
});

test("text and link jobs take a place, explicit request dispatches cannot join", async () => {
	await claim("text", []);
	expect(await db.use((tx) => draftAssignments(tx, "text"))).toEqual([]);
	await expect(
		write(async (tx) => {
			await tx.run(sql`INSERT INTO image_batch(id,binding,provider,revision,model,operation,terms_digest,disclosure_version,quote,accepted_unknown,request_count,retry_limit,created_at,deadline)
			VALUES ('dispatch','binding','poyo',1,'seedream','generate','terms','1','{}',0,2,0,0,120000)`);
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,batch_id,slot,attempt)
			VALUES ('member','member','poyo',1,'{}','submitting','seedream',1,'dispatch',1,1)`);
			return claimDraftMember(tx, "runtime", "member", "other", [], () => 60);
		}),
	).rejects.toThrow("draft");
	for (let i = 2; i <= 19; i++) await claim(String(i), []);
	const race = await Promise.allSettled([claim("last", []), claim("full", [])]);
	expect(race.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
	expect(
		await db.use((tx) => tx.get(sql`SELECT id FROM image_job WHERE id='full'`)),
	).toBeUndefined();
	await write(async (tx) => {
		await tx.run(sql`UPDATE image_job SET state='rejected' WHERE id='text'`);
		expect(await releaseDraftMember(tx, "other", "text")).toBeFalse();
		expect(await releaseDraftMember(tx, "runtime", "text")).toBeTrue();
	});
	expect(await claim("full", [])).toBe(21);
	expect(await db.use((tx) => draftMembers(tx, "batch", 0))).toHaveLength(20);
	expect(await db.use((tx) => draftMembers(tx, "batch", 20))).toEqual([
		{ job_id: "full", position: 21 },
	]);
});

test("durable facts reject invalid counts, phases, positions and authorizations", async () => {
	await claim("a");
	await db.use(async (tx) => {
		for (const statement of [
			"UPDATE draft_member SET position=0",
			"UPDATE draft_member SET position=1.5",
			"UPDATE draft_slot SET authorized=2",
			"UPDATE draft_slot SET position=32",
			"UPDATE draft_slot SET file=5",
			"UPDATE draft_copy SET copy=0",
			"UPDATE draft_copy SET replacement='expired'",
			"UPDATE draft_copy SET outcome='stored'",
			"UPDATE draft_copy SET outcome='unknown'",
			"UPDATE draft_copy SET granted_to='a'",
			"UPDATE draft_copy SET attempts=7",
			"UPDATE draft_copy SET uncertain=1",
			"UPDATE draft_copy SET uncertain_until=123",
			"UPDATE draft_copy SET retired='unreadable'",
		])
			await expect(tx.run(sql.raw(statement)).execute()).rejects.toThrow();
	});
});

const grant = (k = key, owner = "runtime") => write((tx) => grantDraftCopy(tx, owner, k, 20));
const start = (at: number, k = key) => write((tx) => startDraftUpload(tx, "runtime", k, at));
async function begin(at: number, k = key) {
	const marker = await start(at, k);
	if (!marker) throw new Error("Missing draft upload marker.");
	return marker;
}
const handoff = (job: string) => write((tx) => startDraftHandoff(tx, "runtime", job, 90));
const copy = async () => (await db.use((tx) => draftCopies(tx, "batch")))[0];
async function stop(job: string, reason: "interrupted" | "cancelled" = "cancelled") {
	expect(await write((tx) => stopDraftMember(tx, "runtime", job, reason, 30))).toBeTrue();
}
test("a stopped reserver loses authority, a waiter cannot win, and a stopped initiator retains custody", async () => {
	await claim("left");
	await claim("waiter", shared);
	await claim("next");
	await claim("other");
	await stop("left");
	expect(await grant(key, "stale")).toBeUndefined();
	expect(await write((tx) => cancelDraftCopy(tx, "runtime", key, 25))).toBeFalse();
	expect(await Promise.all([grant(), grant()])).toEqual(["next", undefined]);
	expect(await copy()).toMatchObject({ granted_to: "next", reserved_by: "left" });
	expect(await handoff("waiter")).toBeFalse();
	expect(await write((tx) => stopDraftMember(tx, "runtime", "next", "cancelled", 30))).toBeFalse();
	await stop("next", "interrupted");
	expect(await write((tx) => releaseDraftMember(tx, "runtime", "next"))).toBeFalse();
	const attempt = await begin(30);

	expect(await start(31)).toBeUndefined();
	expect(await write((tx) => endDraftUpload(tx, "stale", attempt, "stored", 40))).toBeFalse();
	expect(await write((tx) => endDraftUpload(tx, "runtime", attempt, "retry", 40))).toBeTrue();
	const retry = await begin(50);
	expect(await write((tx) => endDraftUpload(tx, "runtime", attempt, "stored", 60))).toBeFalse();
	expect(await write((tx) => endDraftUpload(tx, "runtime", retry, "stored", 60))).toBeTrue();
	expect(await write((tx) => releaseDraftMember(tx, "runtime", "next"))).toBeTrue();
	expect(await claim("late")).toBe(5);
	expect(await Promise.all([handoff("waiter"), handoff("waiter")])).toEqual([true, false]);
	const assigned = await db.use((tx) => draftAssignments(tx, "waiter"));
	expect(
		assigned.map((s) => [
			s.used,
			s.outcome,
			s.attempts,
			s.uncertain,
			s.uncertain_from,
			s.uncertain_until,
		]),
	).toEqual(Array(2).fill([1, "stored", 2, 1, 30, 600040]));
	expect(await write((tx) => retireDraftCopy(tx, "runtime", key, "unreadable"))).toBeTrue();
	expect(await handoff("late")).toBeFalse();
	await expect(claim("stale", shared)).rejects.toThrow();
	await claim(
		"fresh",
		repeated.map((s) => ({ ...s, copy: 2, transfer: "unreadable" })),
	);
	expect(await db.use((tx) => draftCopies(tx, "batch", key))).toMatchObject([
		{ copy: 2, replacement: "unreadable" },
	]);
	expect((await db.use((tx) => draftAssignments(tx, "waiter")))[0]).toMatchObject({
		used: 1,
		copy: 1,
	});
});
test("pre-grant cancellation closes only the abandoned copy, once", async () => {
	await claim("left");
	await claim("waiter", shared);
	await stop("left");
	expect(await grant()).toBeUndefined();
	expect(await write((tx) => cancelDraftCopy(tx, "stale", key, 25))).toBeFalse();
	expect(await write((tx) => cancelDraftCopy(tx, "runtime", key, 25))).toBeTrue();
	expect(await write((tx) => cancelDraftCopy(tx, "runtime", key, 25))).toBeFalse();
	expect(await copy()).toMatchObject({ outcome: "cancelled", attempts: 0, granted_to: null });
	await claim(
		"fresh",
		repeated.map((s) => ({ ...s, copy: 2, transfer: "cancelled" })),
	);
	expect(await handoff("waiter")).toBeFalse();
});
test("first-use storage permits only the grant owner, and no-file handoff is one-shot", async () => {
	await claim("owner");
	await claim("waiter", shared);
	await grant();
	const attempt = await begin(30);
	await write((tx) => endDraftUpload(tx, "runtime", attempt, "first-use", 40));
	expect(await handoff("waiter")).toBeFalse();
	expect(await handoff("owner")).toBeTrue();
	await claim(
		"new",
		repeated.map((s) => ({ ...s, copy: 2, transfer: "first-use" })),
	);
	await claim("text", [], "no-files");
	expect(await handoff("text")).toBeTrue();
	expect(await handoff("text")).toBeFalse();
});
test("six uncertain attempts stop the transfer once, without a seventh marker", async () => {
	await claim("a");
	await grant();
	for (let i = 1; i <= 6; i++) {
		const attempt = await begin(30 + i);
		expect(await write((tx) => endDraftUpload(tx, "runtime", attempt, "retry", 30 + i))).toBeTrue();
	}
	expect(await start(99)).toBeUndefined();
	expect(await copy()).toMatchObject({ attempts: 6, uncertain: 6, outcome: "unknown" });
	await claim(
		"new",
		repeated.map((s) => ({ ...s, copy: 2, transfer: "failed" })),
	);
});
test("a corrected unsent marker cannot hide earlier uncertainty or settle the next attempt", async () => {
	await claim("a");
	await grant();
	await write((tx) => draftBackoff(tx, "runtime", key, 25));
	const a = await begin(30);
	await write((tx) => endDraftUpload(tx, "runtime", a, "retry", 31));
	const b = await begin(40);
	await write((tx) => endDraftUpload(tx, "runtime", b, "unsent", 41));
	const c = await begin(40);
	expect(await write((tx) => endDraftUpload(tx, "runtime", b, "stored", 42))).toBeFalse();
	await write((tx) => endDraftUpload(tx, "runtime", c, "unsent", 43));
	await write((tx) => stopDraftUpload(tx, "runtime", key, 45));
	expect(await copy()).toMatchObject({
		attempts: 1,
		uncertain: 1,
		outcome: "unknown",
		uncertain_until: 600031,
	});
});

test("recovery publishes only committed cancellations of newly abandoned copies", async () => {
	await claim("first");
	await stop("first");
	expect(await write((tx) => cancelDraftCopy(tx, "runtime", key, 31))).toBeTrue();
	await claim(
		"replacement",
		repeated.map((s) => ({ ...s, copy: 2, transfer: "cancelled" })),
	);
	await claim("current", repeated, "current-batch", "next");
	const recovery = fileAttemptStore(db, "next");
	const cancelled: DraftCancellation[] = [];
	const recover = () => recovery.recover(100, (copy) => cancelled.push(copy));
	await db.use((tx) =>
		tx.run(sql`CREATE TRIGGER abort_recovery BEFORE UPDATE ON draft_member
			BEGIN SELECT RAISE(ABORT, 'recovery interrupted'); END`),
	);
	await expect(recover()).rejects.toThrow();
	expect(cancelled).toEqual([]);
	await db.use((tx) => tx.run(sql`DROP TRIGGER abort_recovery`));
	await recover();
	await recover();
	expect(cancelled).toEqual([
		{
			job: { id: "replacement", provider: "poyo", model: "fixture", operation: null },
			key: { file: 2, copy: 2 },
		},
	]);
	expect((await db.use((tx) => draftAssignments(tx, "current")))[0].outcome).toBe("reserved");
});

test("restart settles a shared flight once and preserves terminal members and handoff evidence", async () => {
	await claim("a");
	await claim("b", shared);
	await claim("stopped", shared);
	await stop("stopped");
	await grant();
	await start(45);
	await claim("text", [], "no-files");
	await claim("sent", [], "no-files");
	await handoff("sent");
	await claim("pending", repeated, "reserved");
	const storedKey = { ...key, batch: "stored" };
	await claim("stored", repeated, "stored");
	await claim("edit", shared, "stored");
	await grant(storedKey);
	const stored = await begin(50, storedKey);
	await write((tx) => endDraftUpload(tx, "runtime", stored, "stored", 55));
	await handoff("edit");
	await fileAttemptStore(db, "runtime").recover(70);
	expect((await copy()).outcome).toBe("uploading");
	const { directory } = db;
	await db.close();
	db = await openInstallation(directory);
	const recovery = fileAttemptStore(db, "next");
	expect(await recovery.recover(100)).toEqual([]);
	await recovery.recover(200);
	await imageJobStore(db).recover(200);
	expect(await copy()).toMatchObject({
		attempts: 1,
		uncertain: 1,
		outcome: "unknown",
		uncertain_from: 45,
		uncertain_until: 600100,
	});
	for (const job of ["a", "b"]) {
		expect(await imageJobStore(db).get(job)).toMatchObject({
			state: "unknown",
			file_phase: "upload-unknown",
			file_stop: "interrupted",
			uncertain_from: null,
		});
		expect((await db.use((tx) => draftAssignments(tx, job)))[0]).toMatchObject({
			attempts: 1,
			uncertain: 1,
			used: 0,
		});
	}
	expect(await imageJobStore(db).get("stopped")).toMatchObject({ file_stop: "cancelled" });
	expect(await imageJobStore(db).get("stored")).toMatchObject({
		file_phase: "stored",
		file_stop: "interrupted",
	});
	expect(await imageJobStore(db).get("edit")).toMatchObject({
		file_phase: "edit-unknown",
		state: "unknown",
	});
	expect(await imageJobStore(db).get("text")).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		file_stop: null,
		file_phase: null,
	});
	expect(await imageJobStore(db).get("sent")).toMatchObject({ state: "unknown", file_phase: null });
	expect(await imageJobStore(db).get("pending")).toMatchObject({
		file_phase: "unsent",
		file_stop: "interrupted",
	});
	expect((await db.use((tx) => draftAssignments(tx, "pending")))[0].outcome).toBe("cancelled");
	expect(await db.use((tx) => tx.all(sql`SELECT job_id FROM draft_member WHERE live=1`))).toEqual(
		[],
	);
});

test.each([true, false])(
	"restart between attempts preserves earlier uncertainty (%j)",
	async (uncertain) => {
		await claim("owner");
		await grant();
		if (uncertain) {
			const attempt = await begin(30);
			await write((tx) => endDraftUpload(tx, "runtime", attempt, "retry", 35));
		}
		const marker = await begin(40);
		const window = await write((tx) => recordPoyoUploadStart(tx, 40));
		await write((tx) =>
			endDraftUpload(tx, "runtime", marker, "unsent", 50, { windowStart: window }),
		);
		expect(await db.use((tx) => tx.all(sql`SELECT started FROM poyo_upload_start`))).toEqual([]);
		await fileAttemptStore(db, "next").recover(70);
		expect(await copy()).toMatchObject({
			attempts: Number(uncertain),
			uncertain: Number(uncertain),
			outcome: uncertain ? "unknown" : "unsent",
			uncertain_until: uncertain ? 600035 : null,
		});
	},
);
test("copy history pages across replacements and file boundaries, with exact event attribution", async () => {
	const next = { ...first, file: 4, position: 4 };
	await claim("a", [first, next]);
	const other = { ...key, file: 4 };
	await grant(other);
	const marker = await begin(30, other);
	await write((tx) => endDraftUpload(tx, "runtime", marker, "stored", 35));
	const member = await db.use((tx) => draftMembership(tx, "a"));
	expect(member).toEqual({ batch_id: "batch", position: 1 });
	await stop("a", "interrupted");
	for (let copy = 1; copy <= 21; copy++) {
		expect(await write((tx) => cancelDraftCopy(tx, "runtime", { ...key, copy }, 25))).toBeTrue();
		await claim(`replacement-${copy}`, [
			{ ...first, copy: copy + 1, transfer: "cancelled" },
			{ ...next, transfer: null },
		]);
		await stop(`replacement-${copy}`);
		await write((tx) => releaseDraftMember(tx, "runtime", `replacement-${copy}`));
	}
	const page = await db.use((tx) => draftCopies(tx, "batch"));
	expect(page).toHaveLength(20);
	expect(await db.use((tx) => draftCopies(tx, "batch", page[19]))).toMatchObject([
		{ file: 2, copy: 21 },
		{ file: 2, copy: 22 },
		{ file: 4, copy: 1 },
	]);
	expect(await db.use((tx) => draftCopyMembers(tx, { ...key, file: 4 }, 20))).toHaveLength(2);
	const assignments = await db.use((tx) => draftAssignments(tx, "replacement-1"));
	expect(assignments.find((s) => s.position === 2)).toMatchObject({
		file: 2,
		copy: 2,
		outcome: "cancelled",
	});
});
test("a receipt deadline stays fixed for claim and handoff, even after an uncertain attempt", async () => {
	await claim("a");
	await grant();
	const first = await begin(30);
	await write((tx) => endDraftUpload(tx, "runtime", first, "retry", 35));
	const second = await begin(40);
	await write((tx) => endDraftUpload(tx, "runtime", second, "stored", 50, { expiresAt: 90 }));
	expect(await copy()).toMatchObject({
		attempts: 2,
		retries_used: 1,
		first_try_at: 30,
		expires_at: 90,
		settled_at: 50,
	});
	await claim("another", shared);
	await expect(claim("stale", shared, "batch", "runtime", 90)).rejects.toThrow(DraftReceiptExpired);
	expect(await handoff("a")).toBeFalse();
	expect(await write((tx) => retireDraftCopy(tx, "runtime", key, "expired"))).toBeTrue();
	await expect(claim("stale", shared)).rejects.toThrow();
});
test("an unsent retry can consume budget without consuming a sent attempt", async () => {
	await claim("a");
	await grant();
	await write((tx) => draftBackoff(tx, "runtime", key, 25));
	const marker = await begin(40);
	await write((tx) => endDraftUpload(tx, "runtime", marker, "unsent", 50));
	expect(await copy()).toMatchObject({ attempts: 0, retries_used: 0, first_try_at: 25 });
	const late = await begin(700000);
	await write((tx) =>
		endDraftUpload(tx, "runtime", late, "unsent", 700010, { chargeUnsent: true }),
	);
	expect(await copy()).toMatchObject({ attempts: 0, retries_used: 1 });
});

test("an idle batch can replace an expired receipt after its last dispatch released", async () => {
	await claim("a");
	await grant();
	const marker = await begin(70);
	await write((tx) => endDraftUpload(tx, "runtime", marker, "stored", 80, { expiresAt: 100 }));
	await stop("a", "interrupted");
	expect(await write((tx) => releaseDraftMember(tx, "runtime", "a"))).toBeTrue();
	const renewal = repeated.map((slot) => ({ ...slot, copy: 2, transfer: "expired" as const }));
	await expect(claim("early", renewal, "batch", "runtime", 99)).rejects.toThrow("draft");
	expect(await claim("renewed", renewal, "batch", "runtime", 100)).toBe(2);
	expect(await db.use((tx) => draftCopies(tx, "batch"))).toMatchObject([
		{ copy: 1, retired: "expired" },
		{ copy: 2, replacement: "expired", outcome: "reserved" },
	]);
});

test("the first grant opens one interval through later grants and the model handoff", async () => {
	const later = { ...first, file: 4, position: 4 };
	const other = { ...key, file: 4 };
	await claim("owner", [first, later]);
	await claim(
		"share",
		[first, later].map((s) => ({ ...s, transfer: null })),
	);
	const jobs = imageJobStore(db);
	expect(await jobs.get("owner")).toMatchObject({ wallet_open: 0 });
	await grant();
	expect(await jobs.get("owner")).toMatchObject({ wallet_open: 1, wallet_overlap: 0 });
	await jobs.recordBefore("owner", "20", 21);
	const a = await begin(25);
	await write((tx) => endDraftUpload(tx, "runtime", a, "stored", 30));
	await write((tx) => grantDraftCopy(tx, "runtime", other, 40));
	const b = await begin(45, other);
	await write((tx) => endDraftUpload(tx, "runtime", b, "stored", 50));
	expect(await handoff("owner")).toBeTrue();
	expect(await jobs.get("owner")).toMatchObject({
		wallet_open: 1,
		wallet_overlap: 0,
		wallet_before: "20",
		wallet_before_at: 21,
	});
	expect(await jobs.get("share")).toMatchObject({ wallet_open: 0, wallet_overlap: 0 });
	expect(await handoff("share")).toBeTrue();
	for (const job of ["owner", "share"])
		expect(await jobs.get(job)).toMatchObject({ wallet_open: 1, wallet_overlap: 1 });
});

test("a stopped initiator covers a shared grant through settlement, then releases the wallet", async () => {
	await claim("owner");
	await claim("share", shared);
	await grant();
	const flight = await begin(25);
	await stop("owner", "interrupted");
	const jobs = imageJobStore(db);
	expect(await jobs.canReadFileWallet("owner", "runtime", 31)).toBeUndefined();
	await jobs.finishWallet("owner", null, 31, "runtime");
	expect(await jobs.get("owner")).toMatchObject({ wallet_open: 1, wallet_overlap: 0 });
	await claim("other", [], "other");
	expect(await handoff("other")).toBeTrue();
	expect(await jobs.get("other")).toMatchObject({ wallet_open: 1, wallet_overlap: 1 });
	await jobs.finishWallet("other", null, 92);
	await write((tx) => endDraftUpload(tx, "runtime", flight, "stored", 95));
	expect(await jobs.get("owner")).toMatchObject({ wallet_open: 1, wallet_finish_by: 10095 });
	await jobs.finishWallet("owner", "20", 96, "runtime");
	expect(await write((tx) => startDraftHandoff(tx, "runtime", "share", 100))).toBeTrue();
	expect(await jobs.get("share")).toMatchObject({ wallet_open: 1, wallet_overlap: 0 });
});

async function independentJob(id: string, now: number) {
	const jobs = imageJobStore(db);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
		VALUES (${id},${id},'poyo',7,'{}','submitting','fixture',${now})`),
	);
	expect(await jobs.beginDispatch(id, "poyo", now)).toBeTruthy();
	const overlap = (await jobs.get(id))?.wallet_overlap;
	await jobs.finishWallet(id, null, now);
	return overlap;
}

test("a successful retry withholds the owner, waiter and late member, but outside work only until expiry", async () => {
	await claim("owner");
	await claim("waiter", shared);
	await grant();
	const flight = await begin(25);
	await write((tx) => endDraftUpload(tx, "runtime", flight, "retry", 30));
	const retry = await begin(35);
	await write((tx) => endDraftUpload(tx, "runtime", retry, "stored", 40));
	const jobs = imageJobStore(db);
	const reject = async (id: string, now: number) => {
		expect(await write((tx) => startDraftHandoff(tx, "runtime", id, now))).toBeTrue();
		const result = await jobs.recordSubmission(
			id,
			{ kind: "rejected", reason: "validation" },
			now + 1,
			0,
			0,
			"runtime",
		);
		expect(result).toMatchObject({ wallet_open: 0, wallet_finish_by: null });
	};
	await reject("owner", 50);
	await reject("waiter", 60);
	expect(await independentJob("inside", 600029)).toBe(1);
	expect(await independentJob("after", 600030)).toBe(0);
	await claim("late", shared, "batch", "runtime", 700000);
	await reject("late", 700001);
	const { jobs: history } = await jobs.snapshot();
	for (const id of ["owner", "waiter", "late"]) {
		expect(history.find((j) => j.id === id)).toMatchObject({
			uncertain_from: 25,
			uncertain_until: 600030,
		});
	}
	expect(await independentJob("later", 700010)).toBe(0);
});

test("recovery keeps one bounded window for a lost shared upload after its initiator stopped", async () => {
	await claim("owner");
	await claim("waiter", shared);
	await grant();
	await start(25);
	await stop("owner", "interrupted");
	await fileAttemptStore(db, "next").recover(50);
	const jobs = imageJobStore(db);
	expect(await jobs.get("owner")).toMatchObject({
		state: "rejected",
		wallet_open: 0,
		wallet_finish_by: null,
	});
	expect(await jobs.get("waiter")).toMatchObject({ file_phase: "upload-unknown", wallet_open: 0 });
	expect(await independentJob("inside", 600049)).toBe(1);
	expect(await independentJob("after", 600050)).toBe(0);
});

test("a grant still overlaps other work when its job interval has already closed", async () => {
	await claim("owner");
	await grant();
	await db.use((tx) => tx.run(sql`UPDATE image_job SET wallet_open=0 WHERE id='owner'`));
	expect(await independentJob("during", 30)).toBe(1);
	await write((tx) => stopDraftUpload(tx, "runtime", key, 40));
	expect(await independentJob("after", 41)).toBe(0);
});

test("an accepted model job using a retried copy tracks until completion without an after-read", async () => {
	await claim("owner");
	await grant();
	const flight = await begin(25);
	await write((tx) => endDraftUpload(tx, "runtime", flight, "retry", 30));
	const retry = await begin(35);
	await write((tx) => endDraftUpload(tx, "runtime", retry, "stored", 40));
	expect(await handoff("owner")).toBeTrue();
	const jobs = imageJobStore(db);
	const accepted = await jobs.recordSubmission(
		"owner",
		{ kind: "accepted", taskId: "task" },
		100,
		5,
		0,
		"runtime",
	);
	if (!accepted) throw new Error("Missing acknowledgement.");
	expect(accepted.wallet_open).toBe(1);
	await db.use((tx) => tx.run(sql`UPDATE image_job SET read_token='read' WHERE id='owner'`));
	const saved = await jobs.recordStatus(accepted, "read", 110, {
		state: "failed",
		completedObservation: false,
		transientFailure: null,
		retry: null,
		queryAfter: 0,
		nextReadAt: 0,
		failures: 0,
		note: null,
		failureReason: null,
		billing: null,
		expiresAt: null,
		saveHold: null,
	});
	expect(saved?.job).toMatchObject({ wallet_open: 0, wallet_finish_by: null });
});

test("recovery discards a pending balance read without erasing a stopped initiator's outcome", async () => {
	await claim("owner");
	await grant();
	const flight = await begin(25);
	await write((tx) => endDraftUpload(tx, "runtime", flight, "stored", 28));
	await stop("owner", "interrupted");
	const jobs = imageJobStore(db);
	expect(await jobs.get("owner")).toMatchObject({ wallet_open: 1, wallet_finish_by: 10030 });
	await write((tx) => recoverDraftDispatches(tx, "next", 31));
	expect(await jobs.get("owner")).toMatchObject({
		wallet_open: 0,
		state: "rejected",
		file_stop: "interrupted",
		wallet_after: null,
	});
	expect(await independentJob("later", 32)).toBe(0);
});

test("recovery after model handoff suppresses comparisons indefinitely, even across revisions", async () => {
	await claim("owner");
	await grant();
	const flight = await begin(25);
	await write((tx) => endDraftUpload(tx, "runtime", flight, "stored", 28));
	expect(await handoff("owner")).toBeTrue();
	await write((tx) => recoverDraftDispatches(tx, "next", 95));
	expect(await imageJobStore(db).get("owner")).toMatchObject({
		wallet_open: 0,
		file_phase: "edit-unknown",
	});
	expect(await independentJob("later", 700000)).toBe(1);
});

test("leaving during a shared attempt drops that dependency, including on recovery", async () => {
	await claim("owner");
	await claim("left", shared);
	await grant();
	await start(25);
	await stop("left");
	await write((tx) => releaseDraftMember(tx, "runtime", "left"));
	await write((tx) => recoverDraftDispatches(tx, "next", 40));
	const { jobs } = await imageJobStore(db).snapshot();
	expect(jobs.find((j) => j.id === "left")).toMatchObject({
		file_stop: "cancelled",
		wallet_open: 0,
		uncertain_from: null,
	});
	expect(jobs.find((j) => j.id === "owner")).toMatchObject({
		uncertain_from: 25,
		uncertain_until: 600040,
	});
});

test("recovery marks open comparisons from other revisions when settling a lost receipt", async () => {
	await claim("owner");
	await grant();
	await start(25);
	await db.use((tx) =>
		tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,wallet_open)
		VALUES ('other','other','poyo',7,'{}','waiting','fixture',30,1)`),
	);
	await write((tx) => recoverDraftDispatches(tx, "next", 40));
	expect((await imageJobStore(db).get("other"))?.wallet_overlap).toBe(1);
});

test("an uncertain ToAPIs transfer never affects Poyo intervals", async () => {
	await claim("owner");
	await db.use((tx) => tx.run(sql`UPDATE image_job SET provider='toapis' WHERE id='owner'`));
	await grant();
	expect((await imageJobStore(db).get("owner"))?.wallet_open).toBe(0);
	const flight = await begin(25);
	expect(await independentJob("during", 26)).toBe(0);
	await write((tx) => endDraftUpload(tx, "runtime", flight, "unknown", 30));
	expect(await independentJob("after", 31)).toBe(0);
});

for (const batch of [false, true])
	for (const operation of ["reference-image-edit", klingSetKey.operation])
		test(`only the exact element contract can claim 31 positions (draft: ${batch}, ${operation})`, async () => {
			const operationKey = { ...klingSetKey, operation };
			const contract = {
				v: 1,
				adapter: "poyo-image-v1",
				...(operation === klingSetKey.operation && { save: klingSeriesSave(2) }),
				operationKey,
				references: 31,
				sources: { references: 3, elementViews: [4, 4, 4, 4, 4, 4, 4] },
			};
			const insert = (
				positions: number[],
				terms: unknown = contract,
				model: string = operationKey.model,
				total = 31,
			) =>
				write(async (tx) => {
					await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,contract)
			VALUES ('edit','edit','poyo',1,'{}','submitting',${model},${operation},10,${batch ? "waiting" : "claimed"},'runtime',${batch ? total : null},${JSON.stringify(terms)})`);
					if (!batch) return claimFileSlots(tx, "edit", positions, total);
					await claimDraftMember(
						tx,
						"runtime",
						"edit",
						"batch",
						positions.map((position) => ({ ...first, file: position, position })),
						() => 60,
					);
				});
			for (const invalid of [
				null,
				{
					...contract,
					operationKey: {
						...operationKey,
						operation:
							operation === klingSetKey.operation ? "reference-image-edit" : klingSetKey.operation,
					},
					save: klingSeriesSave(2),
				},
				...(operation === klingSetKey.operation
					? [
							{ ...contract, save: undefined },
							{ ...contract, save: { ...klingSeriesSave(2), profile: "standard" } },
						]
					: []),
				{ ...contract, operationKey: { ...operationKey, route: "other" } },
				{ ...contract, references: 30 },
				{ ...contract, sources: { ...contract.sources, references: 2 } },
			])
				await expect(insert([31], invalid)).rejects.toThrow();
			await expect(insert([31], contract, "other")).rejects.toThrow();
			await expect(insert([30], contract, operationKey.model, 30)).rejects.toThrow();
			for (const positions of [
				[31, 30],
				[31, 31],
				[32],
				Array.from({ length: 11 }, (_, i) => 21 + i),
			])
				await expect(insert(positions)).rejects.toThrow();
			for (const table of ["image_job", "draft_member", "draft_slot", "draft_copy", "file_slot"])
				expect(await db.use((tx) => tx.all(sql`SELECT * FROM ${sql.identifier(table)}`))).toEqual(
					[],
				);
			await insert([31]);
			if (batch) {
				expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
					{ file: 31, position: 31, copy: 1 },
				]);
				await stop("edit");
				expect(
					await write((tx) =>
						cancelDraftCopy(tx, "runtime", { batch: "batch", file: 31, copy: 1 }, 61),
					),
				).toBeTrue();
			} else {
				await db.close();
				db = await openInstallation(db.directory);
				await fileAttemptStore(db, "other").recover(70);
				expect(await imageJobStore(db).get("edit")).toMatchObject({
					file_references: 31,
					file_stop_slot: 31,
					file_stop: "interrupted",
				});
			}
		});
