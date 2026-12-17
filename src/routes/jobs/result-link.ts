export type ResultFile = {
	position: number;
	role: "primary" | "alternate";
	state: "available" | "expired" | "unavailable" | "invalid" | "missing" | "failed";
	deadline: number;
	kind: "expiry" | "retention";
	label: string;
	local?: string;
	revision?: string;
};

export function linkMessage(file: ResultFile, now: number) {
	const expires = file.kind === "expiry";
	if (file.state === "available" && file.deadline > now) {
		const date = new Date(file.deadline).toUTCString();
		return `${expires ? "Provider expiry" : "Siluet keeps until"} ${date} · May expire sooner`;
	}
	if (file.state === "expired" || file.state === "available")
		return expires ? "Provider link expired" : "Link no longer kept";
	return file.state === "failed" ? "File failed" : `Provider link ${file.state}`;
}

/** One opening holds one exact value. A null clock means the session or job changed. */
export function discloseLink(
	id: string,
	file: ResultFile,
	now: () => number | null,
	send: (path: string, init: RequestInit) => Promise<Response> = fetch,
) {
	const { position, role, deadline, kind, revision } = file;
	const controller = new AbortController();
	const { signal } = controller;
	const matches = (other: ResultFile) =>
		typeof revision === "string" &&
		other.revision === revision &&
		other.position === position &&
		other.role === role &&
		other.deadline === deadline &&
		other.kind === kind;
	const available = (other: ResultFile) => other.state === "available" && matches(other);
	// Allow three five-second heartbeat intervals. Check the clock as well
	// as the timer so queued replies cannot revive a watch after sleep.
	const timeout = 15_000;
	let pulseUntil = Infinity;
	let timer: ReturnType<typeof setTimeout>;
	const live = () =>
		!signal.aborted && available(file) && (now() ?? Infinity) < Math.min(deadline, pulseUntil);
	let text = "";
	let request = 0;
	let cancelCheck: (() => void) | undefined;
	function close() {
		text = "";
		clearTimeout(timer);
		cancelCheck?.();
		controller.abort();
	}
	async function listen(body: ReadableStream<Uint8Array>) {
		try {
			const reader = body.getReader();
			while (live()) {
				pulseUntil = (now() ?? 0) + timeout;
				timer = setTimeout(close, timeout);
				if ((await reader.read()).done) break;
				clearTimeout(timer);
			}
		} catch {
			// A disconnected watch also withdraws the link.
		}
		close();
	}
	const post = (path: string) =>
		send(path, {
			method: "POST",
			cache: "no-store",
			redirect: "error",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ id, position, role }),
			signal,
		});

	// A shared bearer renewal can outlive an aborted request. Settle the
	// clipboard data independently on timeout, closure or a newer Copy.
	async function confirmLink() {
		cancelCheck?.();
		const until = (now() ?? 0) + timeout;
		const { promise, resolve } = Promise.withResolvers<string>();
		const cancel = () => resolve("");
		cancelCheck = cancel;
		const check = setTimeout(cancel, timeout);
		try {
			const value = await Promise.race([read(), promise]);
			return (now() ?? Infinity) < until ? value : "";
		} finally {
			clearTimeout(check);
			if (cancelCheck === cancel) cancelCheck = undefined;
		}
	}

	async function read(show = false): Promise<string> {
		if (!live()) return "";
		try {
			const response = await post("/jobs/result-link");
			const value = response.ok && (await response.json());
			if (
				value &&
				matches(value) &&
				typeof value.url === "string" &&
				value.url.length <= 8_192 &&
				new URL(value.url).protocol === "https:"
			) {
				if (show && value.watch) {
					// A redirect exclusion can commit while the Show response is in transit.
					// Wait for the subscribed server to confirm this exact revision.
					const watch = await post("/jobs/result-link/watch");
					if (!watch.ok || !watch.body || watch.headers.get("X-Revision") !== revision) {
						close();
						return "";
					}
					void listen(watch.body);
					// The watch headers can also arrive late, before the final stream
					// close. Authorize the value again with the listener already active.
					if ((await confirmLink()) !== value.url) close();
				}
				return value.url;
			}
		} catch {
			// Neither exception text nor error bodies belong in Jobs.
		}
		return "";
	}
	return {
		id,
		available,
		signal,
		close,
		async show() {
			const current = ++request;
			const value = await read(true);
			if (current !== request || !live()) return;
			text = value;
			return text;
		},
		async copy(write: (value: string | Promise<Blob>) => Promise<void>) {
			if (!text) return;
			if (!live()) return close();
			const current = ++request;
			// WebKit needs the clipboard call in the click. Only release the
			// watched link to the clipboard once Jobs confirms it again.
			const watched = pulseUntil !== Infinity;
			const data = watched
				? confirmLink().then((value) => {
						if (current !== request) throw Error();
						if (live() && value === text) return new Blob([value], { type: "text/plain" });
						close();
						throw Error();
					})
				: undefined;
			// A denied or missing clipboard may never consume the promise.
			// Manual selection must still wait for the same check.
			const verified = data?.catch(() => null);
			let copied = true;
			try {
				await write(data ?? text);
			} catch {
				copied = false;
			}
			if (verified && !(await verified)) return;
			if (current !== request) return;
			if (!live()) return close();
			return copied;
		},
	};
}
