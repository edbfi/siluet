import { automaticHeader } from "../lib/core/contract";

const worker = self as unknown as ServiceWorkerGlobalScope;
const answerMs = 15_000;

// Not awaited: a page can wait for the worker to be active while the claim waits for that page.
worker.addEventListener("activate", () => void worker.clients.claim());
worker.addEventListener("message", (event) => {
	if (event.data === "claim") event.waitUntil(worker.clients.claim());
});

/**
 * Images and players cannot send the tab's bearer themselves, so this adds it. The bearer comes from
 * the page that asked and is kept nowhere.
 */
worker.addEventListener("fetch", (event) => {
	const { request, clientId } = event;
	const url = new URL(request.url);
	if (
		request.method === "GET" &&
		clientId &&
		url.origin === worker.location.origin &&
		url.pathname.startsWith("/media/")
	)
		event.respondWith(load(request, clientId));
});

async function load(request: Request, clientId: string) {
	const client = await worker.clients.get(clientId);
	if (!client) return Response.error();
	const range = request.headers.get("range");
	const send = (bearer: string) =>
		fetch(request.url, {
			headers: {
				authorization: `Bearer ${bearer}`,
				// Pages load pictures by themselves, and say when the owner asked for a file.
				[automaticHeader]: request.headers.get(automaticHeader) ?? "true",
				...(range && { range }),
			},
			signal: request.signal,
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
		});
	const bearer = await askFor(client, null);
	if (!bearer) return Response.error();
	const response = await send(bearer);
	// 423: the studio is locked, which the page learns by asking for another bearer.
	if (response.status !== 401 && response.status !== 423) return response;
	const renewed = await askFor(client, bearer);
	return renewed ? send(renewed) : response;
}

/** The page's bearer. `rejected` is one the studio refused, which the page then replaces. */
function askFor(client: Client, rejected: string | null) {
	const { port1, port2 } = new MessageChannel();
	return new Promise<string | null>((resolve) => {
		const timer = setTimeout(() => resolve(null), answerMs);
		port1.onmessage = ({ data }) => {
			clearTimeout(timer);
			resolve(typeof data === "string" ? data : null);
		};
		client.postMessage({ rejected }, [port2]);
	}).finally(() => port1.close());
}
