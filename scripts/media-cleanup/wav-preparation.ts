import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequestEvent } from "@sveltejs/kit";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
} from "../../src/lib/server/db/runtime-installation";
import { createWavPreparation } from "../../src/lib/server/services/media-cleanup/preparation";
import {
	assertWavSendSize,
	maxWavSentBytes,
	WavPreparationError,
} from "../../src/lib/server/services/media-cleanup/wav";
import { stageFile } from "../../src/lib/server/services/media-staging/http";
import { createScratchPool } from "../../src/lib/server/services/media-staging/scratch";
import { createStages } from "../../src/lib/server/services/media-staging/stages";
import { parseWavStageDescriptor } from "../../src/lib/shared/media-staging/descriptor";
import type { WavSize } from "./wav-budgets";

export async function measureWavPreparation(
	path: string,
	attachedBytes: WavSize,
	clean: boolean,
	existing?: RuntimeInstallation,
) {
	const directory = existing?.directory ?? (await mkdtemp(join(tmpdir(), "siluet-w1-route-")));
	try {
		const installation = existing ?? (await openRuntimeInstallation(directory));
		try {
			const pool = createScratchPool(installation);
			await pool.reclaim();
			const scratch = await pool.scope("image");
			const stages = createStages(scratch);
			try {
				const setting = { revision: 0, enabled: clean };
				const prepareLocalWav = createWavPreparation(installation, {
					readCleaning: async () => setting,
				});
				const file = Bun.file(path);
				if (file.size !== attachedBytes) throw new Error("Unexpected W1 attachment size.");
				const draft = crypto.randomUUID();
				const session = { username: "fixture", digest: "fixture-session" };
				const request = new Request(`http://127.0.0.1/video/files/${draft}/audio`, {
					method: "POST",
					headers: {
						"content-type": "application/octet-stream",
						"content-length": String(attachedBytes),
					},
					body: file.stream(),
				});
				const start = performance.now();
				const response = await stageFile(
					{
						request,
						params: { draft },
						locals: {
							session,
							studio: { stages, prepareLocalWav, access: { live: async () => session.username } },
						},
					} as unknown as RequestEvent,
					"audio",
				);
				const elapsedMs = performance.now() - start;
				if (!response.ok) throw new Error(`W1 stage route refused: ${await response.text()}`);
				const result = await response.json();
				const descriptor = parseWavStageDescriptor(result.stage);
				const preparedBytes = clean ? 68 + 15 * 48_000 * 2 * 3 : attachedBytes;
				if (
					descriptor?.size !== preparedBytes ||
					descriptor?.transform !== (clean ? "none" : "original") ||
					result.wav.duration !== 15 ||
					result.wav.sampleRate !== 48_000 ||
					result.wav.bitsPerSample !== 24 ||
					result.wav.channels !== 2 ||
					pool.used !== preparedBytes
				)
					throw new Error("Unexpected W1 prepared fixture.");
				await stages.discardDraft({ owner: session.username, session: session.digest, draft });
				if (pool.used !== 0 || (await readdir(scratch.directory)).length)
					throw new Error("The W1 route left a scratch reservation or file.");
				const tooLargeToSend = !clean && attachedBytes > maxWavSentBytes;
				try {
					assertWavSendSize(descriptor.size);
				} catch (error) {
					if (
						!tooLargeToSend ||
						!(error instanceof WavPreparationError) ||
						error.code !== "sent-size"
					)
						throw error;
					return { attachedBytes, preparedBytes, sentBytes: 0, elapsedMs, outcome: "sent-size" };
				}
				if (tooLargeToSend) throw new Error("Review admitted an oversized W1 original.");
				return {
					attachedBytes,
					preparedBytes,
					sentBytes: preparedBytes,
					elapsedMs,
					outcome: "prepared",
				};
			} finally {
				await stages.close();
			}
		} finally {
			if (!existing) await installation.close();
		}
	} finally {
		if (!existing) await rm(directory, { recursive: true, force: true });
	}
}

export type WavPreparationMeasurement = Awaited<ReturnType<typeof measureWavPreparation>>;
