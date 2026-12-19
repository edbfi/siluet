import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { claimDraftMember, type DraftSlot, draftCopies, releaseDraftMember } from "./draft-batch";
import {
	endDraftUpload,
	retireDraftCopy,
	startDraftHandoff,
	startDraftUpload,
	stopDraftUpload,
} from "./draft-copy";
import {
	type DraftDispatchAction,
	eligibleDraftGrant,
	reconcileDraftDispatch,
} from "./draft-dispatch";
import { imageJobStore } from "./image-job-store";
import { type Installation, type InstallationTransaction, openInstallation } from "./installation";

let db: Installation;
const owner = "runtime";
const write = <T>(run: (tx: InstallationTransaction) => Promise<T>) =>
	db.use((c) => c.transaction(run, { behavior: "immediate" }));

beforeEach(async () => {
	db = await openInstallation(await createOwnerDirectory());
	await write(async (tx) => {
		await tx.run(
			sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=1`,
		);
	});
});
afterEach(async () => {
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

const key = { batch: "batch", file: 1, copy: 1 };
const first = { position: 1, file: 1, copy: 1, transfer: "first" } as const;
const share = { ...first, transfer: null };
function claim(job: string, slots: DraftSlot[] = [first], batch = key.batch) {
	return write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
			VALUES (${job},${job},'toapis',1,'{}','submitting','fixture',10,'waiting',${owner},4)`);
		return claimDraftMember(tx, owner, job, batch, slots, () => 10);
	});
}
const reconcile = (action?: DraftDispatchAction, now = 20, runtime = owner) =>
	write((tx) => reconcileDraftDispatch(tx, runtime, now, action));
const grant = { kind: "grant", key } as const;
const leave = (job: string) => reconcile({ kind: "stop", job, reason: "cancelled" });

test("Leave preserves the earliest remaining authority across a share-only waiter and two grant contenders", async () => {
	await claim("left");
	await claim("share", [share]);
	await claim("next");
	await claim("last");
	expect((await leave("left")).stopped).toEqual(["left"]);
	expect(await write((tx) => releaseDraftMember(tx, owner, "left"))).toBeTrue();
	expect((await reconcile(grant, 20, "stale")).grantedTo).toBeUndefined();
	const race = await Promise.all([reconcile(grant), reconcile(grant)]);
	expect(race.map((r) => r.grantedTo)).toEqual(["next", undefined]);
	expect((await leave("next")).stopped).toEqual([]);
	expect((await leave("share")).stopped).toEqual(["share"]);
	expect(await db.use((tx) => draftCopies(tx, key.batch))).toMatchObject([
		{ reserved_by: "left", granted_to: "next", outcome: "granted" },
	]);
});

test("the last authorizer leaves once, cancelling the reservation and stopping only its waiters", async () => {
	await claim("left", [first, { ...first, position: 3 }]);
	await claim("share", [share, { ...share, position: 3 }]);
	await claim("other", [first], "other");
	expect(await leave("left")).toMatchObject({ stopped: ["left", "share"], cancelled: [key] });
	expect(await imageJobStore(db).get("share")).toMatchObject({
		state: "rejected",
		file_phase: "unsent",
		file_stop: "cancelled",
		file_stop_slot: 1,
	});
	expect(await reconcile(grant)).toMatchObject({ cancelled: [], stopped: [] });
	expect((await reconcile({ ...grant, key: { ...key, batch: "other" } })).grantedTo).toBe("other");
});

test.each(["rotate", "remove"])(
	"a key change (%s) stops waiting jobs before selection and preserves grants",
	async (change) => {
		await claim("started");
		await claim("share", [share]);
		await claim("queued", [first], "queue");
		await reconcile(grant);
		await write(async (tx) => {
			await tx.run(
				change === "rotate"
					? sql`UPDATE provider_credential SET revision=2`
					: sql`UPDATE provider_credential SET ciphertext=NULL,verified_at=NULL,seedream=NULL`,
			);
		});
		const pending = { ...key, batch: "queue" };
		expect((await reconcile(undefined, 20, "stale")).stopped).toEqual([]);
		expect(await reconcile({ ...grant, key: pending })).toMatchObject({
			stopped: ["share", "queued"],
			cancelled: [pending],
		});
		for (const job of ["share", "queued"])
			expect(await imageJobStore(db).get(job)).toMatchObject({
				file_stop: "key-changed",
				file_phase: "unsent",
			});
		expect(await imageJobStore(db).get("started")).toMatchObject({
			state: "submitting",
			file_phase: "claimed",
		});
	},
);

const later = { ...first, file: 4, position: 4 };
const laterKey = { ...key, file: 4 };
const replacement = { ...later, copy: 2, transfer: "first-use" } as const;
const handoff = (job: string, now = 50) => write((tx) => startDraftHandoff(tx, owner, job, now));
async function settle(
	k = key,
	end: "first-use" | "stored" | "unknown" | "rejected" | "unusable" | "retry" = "stored",
	expiresAt?: number,
) {
	return write(async (tx) => {
		const marker = await startDraftUpload(tx, owner, k, 30);
		if (!marker) throw new Error("Missing grant");
		expect(await endDraftUpload(tx, owner, marker, end, 40, { expiresAt })).toBeTrue();
		return reconcileDraftDispatch(tx, owner, 40);
	});
}

test("grant rechecks later slots before the timer, even when the expired copy is repeated", async () => {
	const repeated = [
		{ ...later, position: 3, file: 3 },
		{ ...later, file: 3 },
	];
	const third = { ...key, file: 3 };
	await claim("authorizer", [first, ...repeated]);
	await claim("share", [share, ...repeated.map((s) => ({ ...s, transfer: null }))]);
	await reconcile({ kind: "grant", key: third });
	expect((await settle(third, "stored", 100)).nextDeadline).toBe(100);
	expect(await reconcile(grant, 100)).toMatchObject({
		stopped: ["authorizer", "share"],
		cancelled: [key],
		retired: [{ ...third, reason: "expired" }],
		nextDeadline: null,
		grantedTo: undefined,
	});
	expect(await imageJobStore(db).get("authorizer")).toMatchObject({
		file_stop: "expired-link",
		file_stop_slot: 3,
	});
	expect(await reconcile(grant, 90)).toMatchObject({
		stopped: [],
		cancelled: [],
		retired: [],
		grantedTo: undefined,
	});
});

test("a first-use receipt belongs to the new initiator and excludes other authorizers before the next grant", async () => {
	await claim("reserver", [first, later]);
	await claim("initiator", [share, later]);
	await claim("other", [first, later]);
	await leave("reserver");
	expect((await reconcile({ kind: "grant", key: laterKey })).grantedTo).toBe("initiator");
	expect(await settle(laterKey, "first-use")).toMatchObject({
		stopped: ["other", "initiator"],
		cancelled: [key],
	});
	expect(await imageJobStore(db).get("other")).toMatchObject({
		file_stop: "unusable",
		file_stop_slot: 4,
	});
	expect(await imageJobStore(db).get("initiator")).toMatchObject({
		file_stop: "cancelled",
		file_stop_slot: 1,
	});
});

test("retiring a later copy cascades through a waiter that alone authorized its replacement", async () => {
	await claim("a", [first, later]);
	await reconcile({ kind: "grant", key: laterKey });
	await settle(laterKey, "first-use");
	await claim("b", [share, replacement]);
	await claim("c", [share, { ...replacement, transfer: null }]);
	const action = { kind: "unreadable", key: laterKey } as const;
	expect((await reconcile(action, 50, "stale")).retired).toEqual([]);
	expect(await reconcile(action, 50)).toMatchObject({
		stopped: ["a", "b", "c"],
		cancelled: [key, { ...laterKey, copy: 2 }],
		retired: [{ ...laterKey, reason: "unreadable" }],
	});
	expect(await reconcile(action, 51)).toMatchObject({ stopped: [], cancelled: [], retired: [] });
	expect(await db.use((tx) => draftCopies(tx, key.batch))).toMatchObject([
		{ outcome: "cancelled" },
		{ outcome: "stored", retired: "unreadable" },
		{ outcome: "cancelled" },
	]);
});

test.each([true, false])(
	"retirement serialized against handoff (handoff wins %j)",
	async (wins) => {
		await claim("a");
		await claim("b", [share]);
		await reconcile(grant);
		await settle();
		const retire = () => reconcile({ kind: "unreadable", key }, 50);
		const [sent, result] = wins
			? await Promise.all([handoff("a"), retire()])
			: (await Promise.all([retire(), handoff("a")])).reverse();
		expect(sent).toBe(wins);
		expect(result).toMatchObject({
			stopped: wins ? ["b"] : ["a", "b"],
			retired: [{ ...key, reason: "unreadable" }],
		});
		expect(await imageJobStore(db).get("a")).toMatchObject({
			state: wins ? "submitting" : "rejected",
		});
		expect(await handoff("b")).toBeFalse();
	},
);

test.each(["unknown", "rejected", "unusable"] as const)(
	"terminal %s stops exact dependents and cancels their pending reservation",
	async (end) => {
		await claim("a", [first, later]);
		await claim("b", [share, { ...later, transfer: null }]);
		await reconcile({ kind: "grant", key: laterKey });
		expect(await settle(laterKey, end)).toMatchObject({ stopped: ["a", "b"], cancelled: [key] });
		expect(await db.use((tx) => draftCopies(tx, key.batch))).toMatchObject([
			{ outcome: "cancelled" },
			{ outcome: end },
		]);
		expect(await imageJobStore(db).get("b")).toMatchObject({
			file_stop_slot: 4,
			file_phase:
				end === "unknown" ? "upload-unknown" : end === "rejected" ? "upload-rejected" : "stored",
		});
	},
);

test("a later replacement still needs a stopped initiator's retry, with no local age cut-off", async () => {
	await claim("initiator", [first, later]);
	await reconcile({ kind: "grant", key: laterKey });
	await settle(laterKey, "first-use");
	await claim("share", [share, replacement]);
	await reconcile(grant);
	await settle(key, "retry");
	expect((await reconcile({ kind: "unreadable", key: laterKey }, 50)).stopped).toEqual([
		"initiator",
	]);
	expect(await write((tx) => releaseDraftMember(tx, owner, "initiator"))).toBeFalse();
	expect((await settle(key)).nextDeadline).toBeNull();
	expect(await write((tx) => releaseDraftMember(tx, owner, "initiator"))).toBeTrue();
	const second = { ...laterKey, copy: 2 };
	expect((await reconcile({ kind: "grant", key: second })).grantedTo).toBe("share");
	expect((await settle(second, "stored", 7_200_000)).nextDeadline).toBe(7_200_000);
	expect(await reconcile(undefined, 7_199_999)).toMatchObject({
		stopped: [],
		nextDeadline: 7_200_000,
	});
	expect(await handoff("share", 7_199_999)).toBeTrue();
	expect((await reconcile(undefined, 7_200_000)).stopped).toEqual([]);
});

test("a planned retry applies only to its own dependents and does not retire a still-usable receipt", async () => {
	await claim("a", [first, later]);
	await reconcile({ kind: "grant", key: laterKey });
	await settle(laterKey, "stored", 100);
	await reconcile(grant);
	await settle(key, "retry");
	await claim("b", [first], "other");
	const other = { ...key, batch: "other" };
	await reconcile({ ...grant, key: other });
	await settle(other, "stored", 90);
	expect(await reconcile({ kind: "retry", key, at: 99 }, 50)).toMatchObject({
		stopped: [],
		needed: true,
		nextDeadline: 90,
	});
	expect(await reconcile({ kind: "retry", key, at: 100 }, 50)).toMatchObject({
		stopped: ["a"],
		needed: false,
		retired: [],
		nextDeadline: 90,
	});
	expect(await db.use((tx) => draftCopies(tx, key.batch))).toMatchObject([
		{ outcome: "retrying" },
		{ outcome: "stored", retired: null },
	]);
	expect((await reconcile(undefined, 90)).stopped).toEqual(["b"]);
});

test("rollback leaves the grant, cancellation and credential check repeatable beyond the first history page", async () => {
	await claim("active");
	for (let i = 0; i < 21; i++) {
		const id = String(i);
		await claim(id, [share]);
		await leave(id);
		await write((tx) => releaseDraftMember(tx, owner, id));
	}
	await claim("new");
	await leave("active");
	await claim("waiting", [first], "second");
	await expect(
		write(async (tx) => {
			await tx.run(sql`UPDATE provider_credential SET revision=2`);
			const result = await reconcileDraftDispatch(tx, owner, 30, grant);
			expect(result.cancelled).toEqual([key, { ...key, batch: "second" }]);
			throw new Error("abort");
		}),
	).rejects.toThrow("abort");
	expect((await reconcile(grant)).grantedTo).toBe("new");
	expect(await imageJobStore(db).get("waiting")).toMatchObject({ state: "submitting" });
});

test("a shared grant survives its initiating member stopping mid-attempt", async () => {
	await claim("a");
	await claim("share", [share]);
	await reconcile(grant);
	const marker = await write((tx) => startDraftUpload(tx, owner, key, 30));
	if (!marker) throw new Error("Missing attempt");
	expect((await reconcile({ kind: "stop", job: "a", reason: "interrupted" }, 31)).stopped).toEqual([
		"a",
	]);
	await write((tx) => endDraftUpload(tx, owner, marker, "retry", 35));
	expect(await reconcile({ kind: "retry", key, at: 40 }, 35)).toMatchObject({
		stopped: [],
		needed: true,
	});
	await settle(key);
	expect(await handoff("share")).toBeTrue();
	expect(await handoff("share")).toBeFalse();
});

test("a granted member's subsequent retirement leaves the next authorized member eligible for grant", async () => {
	await claim("a", [first, later]);
	await reconcile({ kind: "grant", key: laterKey });
	await settle(laterKey, "first-use");
	await claim("b", [first, replacement]);
	await claim("c", [first, { ...replacement, transfer: null }]);
	const result = await write(async (tx) => {
		await retireDraftCopy(tx, owner, laterKey, "unreadable");
		return reconcileDraftDispatch(tx, owner, 60, grant);
	});
	expect(result).toMatchObject({ stopped: ["a"], cancelled: [], grantedTo: "b" });
	expect((await settle(key, "first-use")).stopped).toEqual(["c"]);
});

test("a proven-unsent failure stops dependents and cancels outstanding reservations in the same commit", async () => {
	await claim("a", [first, later]);
	await claim("b", [share, { ...later, transfer: null }]);
	await reconcile(grant);
	const failed = await write(async (tx) => {
		expect(await stopDraftUpload(tx, owner, key, 30)).toBeTrue();
		return reconcileDraftDispatch(tx, owner, 30);
	});
	expect(failed).toMatchObject({ stopped: ["a", "b"], cancelled: [laterKey] });
	expect(await imageJobStore(db).get("b")).toMatchObject({
		state: "rejected",
		file_phase: "unsent",
		file_stop_slot: 1,
	});
	expect(await reconcile({ kind: "grant", key: laterKey })).toMatchObject({
		grantedTo: undefined,
		cancelled: [],
		stopped: [],
	});
});

test("grant order follows the original reservation after Leave and ignores busy or cooling providers", async () => {
	await claim("original", [first, later]);
	await claim("other", [first], "separate");
	await claim("next", [first, later]);
	await leave("original");
	await write(async (tx) => {
		await tx.run(sql`UPDATE provider_gate SET submit_after=50 WHERE provider='toapis'`);
	});
	const eligible = (target: typeof key, time = 50) =>
		write((tx) => eligibleDraftGrant(tx, owner, target, time));
	expect(await eligible(key, 49)).toBeFalse();
	expect(await eligible(laterKey)).toBeFalse();
	const other = { ...key, batch: "separate" };
	expect(await eligible(other)).toBeFalse();
	expect(await eligible(key)).toBeTrue();
	expect((await reconcile(grant, 50)).grantedTo).toBe("next");
	expect(await eligible(laterKey)).toBeFalse();
	await settle();
	expect(await eligible(laterKey)).toBeTrue();
	expect(await eligible(other)).toBeFalse();
});

test("a late shared pair marker releases the reservation blocking the next upload", async () => {
	await claim("marked");
	await claim("other", [first], "other");
	await write((tx) =>
		tx.run(sql`UPDATE image_job SET contract='{"kind":"video-and-last-frame"}' WHERE id='marked'`),
	);
	expect(await reconcile(grant)).toMatchObject({ stopped: ["marked"], cancelled: [key] });
	const next = { ...key, batch: "other" };
	expect(await write((tx) => eligibleDraftGrant(tx, owner, next, 20))).toBeTrue();
	expect((await reconcile({ ...grant, key: next })).grantedTo).toBe("other");
});

test("a pair marker withdraws later grants without losing the in-flight receipt", async () => {
	await claim("marked", [first, later]);
	await reconcile(grant);
	await write(async (tx) => {
		const marker = await startDraftUpload(tx, owner, key, 30);
		if (!marker) throw new Error("Missing grant");
		await tx.run(sql`UPDATE image_job SET contract='{"kind":"video-and-last-frame"}'`);
		expect(await reconcileDraftDispatch(tx, owner, 35)).toMatchObject({
			cancelled: [laterKey],
			stopped: [],
		});
		expect(await endDraftUpload(tx, owner, marker, "stored", 40)).toBeTrue();
		expect((await reconcileDraftDispatch(tx, owner, 40)).stopped).toEqual(["marked"]);
	});
	expect(await imageJobStore(db).get("marked")).toMatchObject({
		state: "rejected",
		file_phase: "stored",
		file_stop: "interrupted",
		file_stop_slot: null,
	});
});
