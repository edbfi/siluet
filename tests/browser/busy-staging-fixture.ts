import { rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import type { RequestEvent } from "@sveltejs/kit";
import { mediaCleaning } from "../../src/lib/server/db/media-cleaning";
import { openRuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import {
	acquirePreparation,
	createMediaPreparation,
} from "../../src/lib/server/services/media-cleanup/preparation";
import { POST } from "../../src/routes/image/files/[draft]/+server";
import { createOwnerDirectory } from "../fixtures/owner-directory";

/** Drive the real image POST with its preparation slot and installation queue contended. */
export async function busyStaging() {
	const directory = await createOwnerDirectory("siluet-busy-stage-");
	const installation = await openRuntimeInstallation(directory);
	const prepareMedia = createMediaPreparation(installation);
	const cleaning = mediaCleaning(installation);
	const attempts = Array.from({ length: 2 }, () => ({
		readQueued: false,
		bodyCancelled: false,
		release: Promise.withResolvers<void>(),
	}));
	return {
		attempts,
		async refuse(incoming: IncomingMessage, url: URL, index: number) {
			// Consume the real upload so XHR can finish sending before the stage reply.
			const chunks: Buffer[] = [];
			for await (const chunk of incoming) chunks.push(chunk);
			const bytes = Buffer.concat(chunks);
			const attempt = attempts[index];
			const body = new ReadableStream<Uint8Array>(
				{
					pull(controller) {
						controller.enqueue(bytes);
						controller.close();
					},
					cancel() {
						attempt.bodyCancelled = true;
					},
				},
				{ highWaterMark: 0 },
			);
			const request = new Request(url, {
				method: "POST",
				headers: {
					"content-type": String(incoming.headers["content-type"]),
					"content-length": String(incoming.headers["content-length"]),
				},
				body,
			});
			using _slot = acquirePreparation(installation);
			void installation.use(() => attempt.release.promise);
			return await POST({
				request,
				params: { draft: url.pathname.split("/").at(-1) },
				locals: {
					session: { username: "creator", digest: "fixture" },
					studio: {
						prepareMedia,
						cleaning: {
							read() {
								const read = cleaning.read();
								attempt.readQueued = true;
								return read;
							},
						},
					},
				},
			} as unknown as RequestEvent);
		},
		async close() {
			for (const attempt of attempts) attempt.release.resolve();
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}
