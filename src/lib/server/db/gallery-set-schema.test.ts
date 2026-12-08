import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { type Installation, openInstallation } from "./installation";

const digest = "a".repeat(64);
const attempt = "6c5c0a7e-1d4f-4f44-9a52-1f3f0f6b8e21";
let directory: string;
let installation: Installation;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openInstallation(directory);
});
afterEach(async () => {
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function refusedByCheck(write: Promise<unknown>) {
	const error = await write.then(
		() => null,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(Error);
	expect(String((error as Error).cause ?? error)).toMatch(/CHECK/i);
}

type Parent = {
	mime?: string;
	set_attempt?: string | null;
	requested?: number | null;
	delivered?: number | null;
	profile?: string | null;
};
const parent = (id: string, row: Parent = {}) => {
	const { mime = "image/jpeg", set_attempt = attempt, requested = 15, delivered = 15 } = row;
	const profile = row.profile === undefined ? "8k" : row.profile;
	return installation.use((db) =>
		db.run(sql`INSERT INTO gallery_image
			(job_id,state,mime,width,height,size,digest,saved_at,set_attempt,requested,delivered,profile)
			VALUES (${id},'saved',${mime},8,8,1,${digest},1,${set_attempt},${requested},${delivered},${profile})`),
	);
};

type Member = {
	position?: number;
	state?: string;
	reason?: string | null;
	writing?: string | null;
	mime?: string | null;
	width?: number | null;
	size?: number | null;
};
const member = (id: string, row: Member = {}) => {
	const { position = 1, state = "saved", reason = null, mime = "image/webp" } = row;
	const saved = state === "saved";
	const writing = row.writing === undefined ? (saved ? attempt : null) : row.writing;
	const width = row.width === undefined ? (saved ? 16_384 : null) : row.width;
	const size = row.size === undefined ? (saved ? 269_484_032 : null) : row.size;
	return installation.use((db) =>
		db.run(sql`INSERT INTO gallery_member
			(job_id,set_attempt,writing_attempt,position,state,reason,mime,width,height,size,digest)
			VALUES (${id},${attempt},${writing},${position},${state},${reason},${saved || row.mime !== undefined ? mime : null},
				${width},${width},${size},${saved ? digest : null})`),
	);
};

test("a v3 set parent carries requested, delivered and profile exactly when it is a set", async () => {
	await parent("fifteen");
	await parent("png", { mime: "image/png", requested: 2, delivered: 1, profile: "standard" });
	await parent("single", { set_attempt: null, requested: null, delivered: null, profile: null });
	await refusedByCheck(parent("sixteen", { requested: 16, delivered: 1 }));
	await refusedByCheck(parent("one", { requested: 1, delivered: 1 }));
	await refusedByCheck(parent("over", { requested: 3, delivered: 4 }));
	await refusedByCheck(parent("none", { delivered: 0 }));
	await refusedByCheck(parent("profile", { profile: "4k" }));
	await refusedByCheck(parent("missing-profile", { profile: null }));
	await refusedByCheck(parent("loose-count", { set_attempt: null, profile: null }));
	await refusedByCheck(parent("video", { mime: "video/mp4" }));
});

test("a v3 member admits positions 1–15, every final state and the 8K byte bound", async () => {
	await parent("set");
	await member("set", { position: 15 });
	await member("set", { position: 2, state: "refused", reason: "decode" });
	await member("set", { position: 3, state: "failed", reason: "provider" });
	await member("set", { position: 4, state: "unavailable", reason: "expired" });
	await member("set", { position: 5, state: "undelivered", reason: "undelivered" });
	await member("set", { position: 6, mime: "image/png" });
	await member("set", { position: 7, mime: "image/jpeg", width: 1 });
	await refusedByCheck(member("set", { position: 16 }));
	await refusedByCheck(member("set", { position: 0 }));
	await refusedByCheck(member("set", { position: 8, size: 269_484_033 }));
	await refusedByCheck(member("set", { position: 8, width: 16_385 }));
	await refusedByCheck(member("set", { position: 8, mime: "image/gif" }));
	await refusedByCheck(member("set", { position: 8, reason: "decode" }));
	await refusedByCheck(member("set", { position: 8, state: "refused" }));
	await refusedByCheck(member("set", { position: 8, state: "refused", reason: "free text" }));
	await refusedByCheck(member("set", { position: 8, writing: null }));
	await refusedByCheck(
		member("set", { position: 8, state: "failed", reason: "provider", writing: attempt }),
	);
	await refusedByCheck(
		member("set", { position: 8, state: "undelivered", reason: "undelivered", mime: "image/png" }),
	);
	await refusedByCheck(member("set", { position: 8, state: "deleting", reason: "link" }));
});

test("a member's reason matches its state", async () => {
	await parent("set");
	const pairs = {
		refused: ["decode", "profile", "mime"],
		failed: ["provider"],
		undelivered: ["undelivered"],
		unavailable: ["link", "expired", "transfer"],
	};
	const reasons = Object.values(pairs).flat();
	let position = 1;
	for (const [state, allowed] of Object.entries(pairs))
		for (const reason of reasons) {
			const insert = member("set", { position: position++, state, reason });
			if (allowed.includes(reason)) await insert;
			else await refusedByCheck(insert);
			if (position > 15) {
				await installation.use((db) => db.run(sql`DELETE FROM gallery_member`));
				position = 1;
			}
		}
});

test("bounded set fields refuse fractional values", async () => {
	await refusedByCheck(parent("requested", { requested: 2.5, delivered: 1 }));
	await refusedByCheck(parent("delivered", { requested: 3, delivered: 1.5 }));
	await parent("set");
	await refusedByCheck(member("set", { position: 1.5 }));
	await refusedByCheck(member("set", { position: 2, width: 1.5 }));
	await refusedByCheck(member("set", { position: 2, size: 1.5 }));
});

test("a job records a failed set's outcomes as one JSON object", async () => {
	const insert = (id: string, outcome: string) =>
		installation.use((db) =>
			db.run(sql`INSERT INTO image_job
				(id,binding,provider,revision,quote,state,model,created_at,save_outcome)
				VALUES (${id},'b','poyo',1,'{}','completed','m',0,${outcome})`),
		);
	await insert("ok", JSON.stringify({ requested: 2, delivered: 0, members: [] }));
	await refusedByCheck(insert("array", "[]"));
	await refusedByCheck(insert("text", "not json"));
});
