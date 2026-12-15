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
	const { position, role, deadline, kind } = file;
	const controller = new AbortController();
	const { signal } = controller;
	const live = () =>
		!signal.aborted && file.state === "available" && (now() ?? Infinity) < deadline;
	let text = "";
	return {
		id,
		file,
		signal,
		close() {
			text = "";
			controller.abort();
		},
		async show() {
			if (!live()) return;
			try {
				const response = await send("/jobs/result-link", {
					method: "POST",
					cache: "no-store",
					redirect: "error",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ id, position, role }),
					signal,
				});
				const value = response.ok && (await response.json());
				if (!live()) return;
				if (
					value &&
					value.position === position &&
					typeof file.revision === "string" &&
					value.revision === file.revision &&
					value.role === role &&
					value.kind === kind &&
					value.deadline === deadline &&
					typeof value.url === "string" &&
					value.url.length <= 8_192 &&
					new URL(value.url).protocol === "https:"
				)
					text = value.url;
			} catch {
				// Neither exception text nor error bodies belong in Jobs.
			}
			if (live()) return text;
		},
		async copy(write: (value: string) => Promise<void>) {
			if (!text || !live()) return;
			try {
				await write(text);
				if (live()) return true;
			} catch {
				if (live()) return false;
			}
		},
	};
}
