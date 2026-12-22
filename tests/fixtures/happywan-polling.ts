import { pairTransport } from "./happywan-pair-callbacks";
import { fetchPairPollFixture, pairPollPreloadReady } from "./pair-poll-preload";

export function pollingPair(shutdown: AbortSignal) {
	const enabled = () => !shutdown.aborted && pairPollPreloadReady();
	const { callbacks, media } = pairTransport((url, init) => {
		const request = { ...init, proxy: false } as const;
		request.signal?.throwIfAborted();
		shutdown.throwIfAborted();
		return fetchPairPollFixture(url, request);
	});
	return { enabled, callbacks, media };
}
