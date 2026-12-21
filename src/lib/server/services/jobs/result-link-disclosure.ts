import type { Installation } from "../../db/installation";
import { type ResultLink, resultLinkStore, watchWanDisclosures } from "../../db/job-result-links";
import { requireSession } from "../../db/owner-proofs";
import { policy, transact } from "../../db/security-state";
import { wanDisclosureHeld } from "../../db/wan-disclosures";
import { staleProof } from "../owner/access-error";
import type { Bearers } from "../owner/bearers";

type Selection = Pick<ResultLink, "position" | "role"> & { id: string };

export function createResultLinkDisclosure(
	installation: Installation,
	bearers: Bearers,
	offlinePair?: () => boolean,
) {
	const links = resultLinkStore(installation, Date.now, offlinePair);
	return async (digest: string, bearer: string, { id, position, role }: Selection) => {
		// Sign-out, rotation and link replacement serialize with this read. Never
		// substitute a new session for the one that admitted the request.
		const link = await transact(installation, async (tx) => {
			if (bearers.session(bearer) !== digest) throw staleProof();
			await policy(tx);
			await requireSession(tx, digest, Date.now());
			const result = await links.disclose(tx, id, { position, role });
			if (result) await requireSession(tx, digest, Date.now());
			return result;
		});
		if (bearers.session(bearer) !== digest) throw staleProof();
		// Save can observe a redirect during the last session read or commit.
		if (!link || (link.watch && wanDisclosureHeld(installation, id))) return null;
		// Keep the fixture guard and the pair's validated clock through handoff.
		if (link.pairAt !== undefined) {
			const at = Date.now();
			if (!offlinePair?.() || !Number.isSafeInteger(at) || at < link.pairAt || at >= link.deadline)
				return null;
		}
		return {
			revision: link.revision,
			...(link.watch && { watch: true }),
			url: link.url,
			deadline: link.deadline,
			kind: link.kind,
			position,
			role,
		};
	};
}

// Subscribe before rechecking a delayed disclosure. Only the revision crosses
// this connection. The client clears its view on EOF, cancellation or failure.
export function createResultLinkWatch(
	installation: Installation,
	disclose: ReturnType<typeof createResultLinkDisclosure>,
	shutdown: AbortSignal,
) {
	let pending = 0;
	return async (digest: string, bearer: string, selection: Selection, request: AbortSignal) => {
		if (pending >= 32 || request.aborted || shutdown.aborted) return null;
		pending++;
		let closed = false;
		let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
		let heartbeat: ReturnType<typeof setInterval> | undefined;
		const unsubscribe = watchWanDisclosures(installation, selection.id, close, selection);
		request.addEventListener("abort", close);
		shutdown.addEventListener("abort", close);
		function close() {
			if (closed) return;
			closed = true;
			pending--;
			unsubscribe();
			request.removeEventListener("abort", close);
			shutdown.removeEventListener("abort", close);
			clearInterval(heartbeat);
			controller?.close();
		}
		try {
			const link = await disclose(digest, bearer, selection);
			if (closed || !link?.watch || !link.revision || Date.now() >= link.deadline) return null;
			const until = link.deadline;
			const pulse = new TextEncoder().encode(":\n\n");
			const body = new ReadableStream<Uint8Array>({
				start(stream) {
					controller = stream;
					stream.enqueue(pulse);
					heartbeat = setInterval(() => {
						if (Date.now() >= until || !stream.desiredSize) close();
						else stream.enqueue(pulse);
					}, 5000);
				},
				cancel() {
					controller = undefined;
					close();
				},
			});
			return new Response(body, {
				headers: {
					"X-Revision": link.revision,
					"Content-Type": "text/event-stream",
					"Cache-Control": "private, no-store",
				},
			});
		} finally {
			if (!controller) close();
		}
	};
}
