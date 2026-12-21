import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import type { ResultDelivery } from "../jobs/tracking";
import { createAutoSave } from "./auto-save";
import type { CaptureBudget } from "./capture";
import { createGallery } from "./gallery";
import { createSlots } from "./slots";
import { verifyImage } from "./verify-image";

export const trial = Object.freeze<CaptureBudget>({
	bytes: 512 * 1024 * 1024,
	headersMs: 60_000,
	stallMs: 30_000,
	totalMs: 600_000,
});
export const now = 1_800_000_000_000;
export const delivery = Object.freeze({
	taskId: "task",
	url: "https://cdn.example.net/image",
	fallback: null,
});

export type DeliveryFixture = Awaited<ReturnType<typeof openDelivery>>;

/** One offline installation per test. Restart keeps the same files and call log. */
export async function openDelivery() {
	const directory = await createOwnerDirectory("original-delivery-");
	let db = await openRuntimeInstallation(directory);
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	const calls: string[] = [];

	const fixture = {
		get db() {
			return db;
		},
		worker: undefined as ReturnType<typeof createAutoSave> | undefined,
		calls,
		interrupt: undefined as ((phase: string) => Promise<void>) | undefined,
		complete,
		restart,
		reopenInstallation,
		start,
		async [Symbol.asyncDispose]() {
			await fixture.worker?.close();
			await db.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
	return fixture;

	async function complete(id: string) {
		const store = imageJobStore(db);
		if (await store.beginDispatch(id, "poyo", now))
			await store.recordSubmission(id, { kind: "accepted", taskId: "task" }, now, 0);
		const job = await db.use((tx) =>
			tx.get<{ binding: string; revision: number; contract: string }>(
				sql`UPDATE image_job SET state='completed',save_due=${now},wallet_open=0 WHERE id=${id} RETURNING binding,revision,contract`,
			),
		);
		if (!job) throw new Error("Missing job");
		return { id, ...job };
	}
	async function reopenInstallation() {
		await fixture.worker?.close();
		fixture.worker = undefined;
		await db.close();
		db = await openRuntimeInstallation(directory);
	}
	async function restart() {
		await reopenInstallation();
		await createGallery(db).recover();
	}
	function start(
		handoff?: string,
		verification = createSlots(1),
		captureLimits: typeof trial | null = trial,
		bytes = referencePng,
		result: () => ResultDelivery = () => delivery,
		clock = () => now,
	) {
		fixture.worker = createAutoSave(db, {
			now: clock,
			captureLimits: captureLimits ?? undefined,
			verification,
			readability: providerStore(db).jobReadability,
			readForSave: async () => {
				calls.push("status");
				await fixture.interrupt?.("status");
				return { kind: "delivered", delivery: result() };
			},
			transport: {
				resolve: async () => {
					await fixture.interrupt?.("resolve");
					return "93.184.216.34";
				},
				request: async () => {
					calls.push("download");
					await fixture.interrupt?.("download");
					return new Response(bytes);
				},
			},
			verify: async (...args) => {
				await fixture.interrupt?.("preview");
				calls.push("preview");
				return verifyImage(...args);
			},
		});
		if (handoff) fixture.worker.deliver(handoff, result());
		fixture.worker.start();
	}
}
