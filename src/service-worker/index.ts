const worker = self as unknown as ServiceWorkerGlobalScope;
type WindowReply = { blob: Blob; start: number; last: number; size: number };

worker.addEventListener("activate", (event) => {
	event.waitUntil(worker.clients.claim());
});

// Firefox may leave a newly opened page without a controller even when the worker
// is active. The page can ask to be claimed without reloading or passing any identity.
worker.addEventListener("message", (event) => {
	if (event.data === "claim") event.waitUntil(worker.clients.claim());
});

worker.addEventListener("fetch", (event) => {
	const { request, clientId } = event;
	if (request.destination !== "video" || request.method !== "GET") return;
	const url = new URL(request.url);
	if (
		url.origin !== worker.location.origin ||
		url.search ||
		!/^\/gallery\/[\w-]+\/playback(?:\/1\/[a-f0-9]{32})?$/.test(url.pathname)
	)
		return;
	event.respondWith(play(clientId, url.pathname, request));
});

// A fresh channel per window, never a broadcast or a lookup by URL. An abandoned player
// cannot borrow another tab's session, even if both tabs have the same Gallery item open.
async function play(clientId: string, path: string, request: Request) {
	const client = clientId && (await worker.clients.get(clientId));
	if (!client) return Response.error();
	const stopped = new AbortController();
	const signal = AbortSignal.any([request.signal, stopped.signal]);
	async function read(client: Client, range: string) {
		signal.throwIfAborted();
		const { port1, port2 } = new MessageChannel();
		const { promise, resolve, reject } = Promise.withResolvers<WindowReply>();
		const cancel = () => {
			port1.postMessage(null);
			reject();
		};
		const timer = setTimeout(cancel, 15000);
		try {
			signal.addEventListener("abort", cancel);
			port1.onmessage = ({ data }) => (data ? resolve(data) : reject());
			port1.onmessageerror = cancel;
			client.postMessage({ path, range }, [port2]);
			return await promise;
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			port1.close();
		}
	}
	// Some players start with a GET without Range. Keep that a 200, but fetch it in
	// exactly the same small authenticated windows as a seek or an open-ended range.
	const range = request.headers.get("range");
	let next: WindowReply | null = await read(client, range ?? "bytes=0-");
	const { start, last, size } = next;
	let offset = start;
	const body = new ReadableStream({
		async pull(controller) {
			const current = next ?? (await read(client, `bytes=${offset}-${last}`));
			next = null;
			const bytes = new Uint8Array(await current.blob.arrayBuffer());
			signal.throwIfAborted();
			controller.enqueue(bytes);
			offset += bytes.byteLength;
			if (offset > last) controller.close();
		},
		cancel() {
			stopped.abort();
		},
	});
	const headers = new Headers({
		"Content-Type": "video/mp4",
		"Content-Length": String(last - start + 1),
		"Accept-Ranges": "bytes",
		"Cache-Control": "no-store",
		"Cross-Origin-Resource-Policy": "same-origin",
	});
	if (range) headers.set("Content-Range", `bytes ${start}-${last}/${size}`);
	return new Response(body, { status: range ? 206 : 200, headers });
}
