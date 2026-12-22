// Preload before provider-fetch.ts. On SIGUSR2 the running process gets another global fetch,
// which only reports each use to the loopback fixture and then fails.
const origin = process.env.SILUET_TEST_PROVIDER_ORIGIN;
const direct = globalThis.fetch;
const report = (path: string) => direct(new URL(path, origin), { method: "POST", proxy: false });

process.on("SIGUSR2", () => {
	const replacement = async () => {
		await report("/replacement/used");
		throw new Error("Unexpected request through the replaced fetch.");
	};
	globalThis.fetch = Object.assign(replacement, { preconnect: direct.preconnect });
	void report("/replacement/ready");
});
