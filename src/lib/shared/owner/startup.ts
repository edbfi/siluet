export const startupHeader = "x-siluet-startup";

const noticeKey = (installation: string) => `siluet-startup-${installation}`;
const read = (key: string) => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};

/** Record authenticated listener observations before handing the response to its caller. */
export function observeStartup(installation: string, fetch: typeof window.fetch) {
	const key = noticeKey(installation);
	return async (input: RequestInfo | URL, init?: RequestInit) => {
		const before = read(key);
		const response = await fetch(input, init);
		const startup = response.type === "basic" ? response.headers.get(startupHeader) : null;
		if (startup && startup !== before && navigator.locks) {
			await navigator.locks
				.request(key, () => {
					const current = read(key);
					if (current === startup) return;
					// Only a request begun after our last observation can establish the current
					// listener. Overlapping different replies cannot be ordered. Fence both until
					// a fresh response settles it. Keep the marker the same size for storage.
					const next = current === before ? startup : `?${crypto.randomUUID().slice(1)}`;
					localStorage.setItem(key, next);
				})
				.catch(() => {});
		}
		return response;
	};
}

/** Share the observation lock with the draft commit. Null means the listener changed. */
export function applyInStartup(
	installation: string,
	startup: string,
	apply: () => Promise<boolean>,
) {
	const key = noticeKey(installation);
	if (!navigator.locks) return false;
	return navigator.locks
		.request(key, () => {
			const current = read(key);
			if (!current || current.startsWith("?")) return false;
			return current === startup ? apply() : null;
		})
		.catch(() => false);
}
