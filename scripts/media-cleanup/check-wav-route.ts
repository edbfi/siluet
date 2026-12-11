import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	scratchFullMessage,
	scratchPoolBytes,
} from "../../src/lib/server/services/media-staging/scratch";
import { maxWavAttachedBytes } from "../../src/lib/shared/media-staging/limits";
import { pcmFormat, pcmSamples, wave } from "../../tests/fixtures/audio/wav";
import { referencePng } from "../../tests/fixtures/reference-image";
import { connectWavOwner, readStage, verifyStage, withWavListener } from "./wav-listener";
import type { ScratchCommand } from "./wav-route-faults";

const format = pcmFormat();
const samples = pcmSamples(16_000);
const wavAt = (size: number) =>
	wave([
		["fmt ", format],
		["JUNK", Buffer.alloc(size - (36 + format.length + samples.length), 0x53)],
		["data", samples],
	]);

async function checkRoute(build: string, root: string) {
	const capped = join(root, "max.wav");
	const retryFile = join(root, "retry.wav");
	const overLimit = maxWavAttachedBytes + 1;
	const bytes = wavAt(8_000_000);
	const digest = createHash("sha256").update(bytes).digest("hex");
	await writeFile(capped, wavAt(maxWavAttachedBytes));
	await writeFile(retryFile, bytes);

	const directory = join(root, "studio");
	const scratch = join(directory, "scratch", "image");
	await withWavListener(
		build,
		directory,
		async (listener) => {
			const owner = await connectWavOwner(listener.origin, listener.token, false);
			const draft = owner.draft();
			const command = async (command: ScratchCommand) => {
				const next = listener.next("scratch");
				listener.send(command);
				return (await next).state;
			};
			const checkScratch = async (used: number, writes: number, partialBytes = 0) => {
				const state = await command("inspect-scratch");
				deepStrictEqual(
					{
						used: state.used,
						preparing: state.preparing,
						writes: state.writes,
						partialBytes: state.partialBytes,
					},
					{ used, preparing: false, writes, partialBytes },
				);
			};

			const refused = await draft.post(new Uint8Array(overLimit));
			strictEqual(refused.status, 413);
			await refused.body?.cancel();
			await checkScratch(0, 0);
			deepStrictEqual(await readdir(scratch), []);
			console.log(
				`W1 HTTP: ${overLimit} attached bytes refused (413), zero writes or held admission.`,
			);

			const { galleryPath } = await command("stage-gallery");
			ok(galleryPath);
			strictEqual((await stat(scratch)).dev, (await stat(galleryPath)).dev);

			// Exhaust the same pool through real staging requests at the attachment cap.
			const drafts = Array.from({ length: 4 }, () => owner.draft());
			const handles: string[] = [];
			for (const held of drafts) {
				const { descriptor } = await readStage(await held.post(Bun.file(capped)));
				strictEqual(descriptor.size, maxWavAttachedBytes);
				handles.push(descriptor.handle);
			}
			const heldBytes = drafts.length * maxWavAttachedBytes;
			ok(heldBytes <= scratchPoolBytes && heldBytes + bytes.length > scratchPoolBytes);
			await checkScratch(heldBytes, drafts.length);
			const full = await draft.post(Bun.file(retryFile));
			strictEqual(full.status, 422);
			deepStrictEqual(await full.json(), {
				code: "stage",
				error: scratchFullMessage,
				enabled: false,
				revision: 1,
			});
			await checkScratch(heldBytes, drafts.length);
			deepStrictEqual((await readdir(scratch)).sort(), handles.sort());
			for (const held of drafts) await held.discard();
			await checkScratch(0, drafts.length);
			deepStrictEqual(await readdir(scratch), []);
			console.log(
				"W1 HTTP: reservation refused beside same-volume D9 Save staging (422), zero new writes.",
			);

			await command("fail-next-write");
			const failed = await draft.post(Bun.file(retryFile));
			strictEqual(failed.status, 422);
			deepStrictEqual(await failed.json(), {
				code: "unavailable",
				error: "WAV preparation unavailable.",
				enabled: false,
				revision: 1,
			});
			await checkScratch(0, drafts.length + 1, 4);
			deepStrictEqual(await readdir(scratch), []);
			deepStrictEqual(await Bun.file(galleryPath).bytes(), new Uint8Array(referencePng));

			const { descriptor } = await readStage(await draft.post(Bun.file(retryFile)));
			strictEqual(descriptor.draft, draft.id);
			strictEqual(descriptor.digest, digest);
			deepStrictEqual(await readdir(scratch), [descriptor.handle]);
			await verifyStage(join(scratch, descriptor.handle), bytes.length, descriptor.digest);
			await checkScratch(bytes.length, drafts.length + 2, 4);
			await draft.discard();
			await checkScratch(0, drafts.length + 2, 4);
			deepStrictEqual(await readdir(scratch), []);
			await command("clean-gallery");
			strictEqual(await Bun.file(galleryPath).exists(), false);
			console.log(
				"W1 HTTP: ENOSPC after a 4-byte write (422), same-draft retry verified and deleted.",
			);
		},
		{ faults: true },
	);
	console.log("W1 HTTP: zero outbound requests.");
}

if (import.meta.main) {
	const [build] = Bun.argv.slice(2);
	if (!build) throw new Error("Pass the isolated W1 route budget build directory.");
	const root = await mkdtemp(join(tmpdir(), "siluet-w1-http-"));
	try {
		await checkRoute(resolve(build), root);
	} finally {
		await rm(root, { force: true, recursive: true });
	}
}
