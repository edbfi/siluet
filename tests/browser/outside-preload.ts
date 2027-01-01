// Runs inside the studio's process. It sends everything meant for the outside network to the test's own
// server, or nowhere, so no journey ever leaves this computer.
import dns from "node:dns/promises";

const port = process.env.SILUET_TEST_OUTSIDE;
const outside = "93.184.216.34";
Object.assign(dns, { lookup: async () => ({ address: outside, family: 4 }) });

const direct = globalThis.fetch;
const redirected = (input: string | URL | Request, init?: BunFetchRequestInit) => {
	const url = new URL(input instanceof Request ? input.url : input);
	if (url.hostname !== outside || !port)
		throw Object.assign(new Error("Unable to connect."), { code: "ECONNREFUSED" });
	return direct(`http://127.0.0.1:${port}${url.pathname}${url.search}`, {
		...init,
		tls: undefined,
	});
};
globalThis.fetch = Object.assign(redirected, { preconnect: direct.preconnect });

// The test also sets how far this process's clock is ahead.
if (port) {
	const real = Date.now;
	const clock = async () => {
		const reply = await direct(`http://127.0.0.1:${port}/clock`);
		return Number(await reply.json());
	};
	// A process started after a lock must see the elapsed time before it checks any session.
	let ahead = await clock();
	Date.now = () => real() + ahead;
	setInterval(async () => {
		ahead = await clock().catch(() => ahead);
	}, 100).unref();
}
