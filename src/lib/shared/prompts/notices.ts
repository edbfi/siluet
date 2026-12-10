type Notice = { id: string; revision: number };

function noticeKey() {
	// Jobs and Privacy have already loaded with the authenticated client's installation.
	const installation = document.querySelector<HTMLMetaElement>(
		'meta[name="siluet-installation"]',
	)?.content;
	return installation ? `siluet-prompts-${installation}` : null;
}

function open(name: string) {
	try {
		return new BroadcastChannel(name);
	} catch {
		return null;
	}
}

function parse(value: string | null): unknown {
	try {
		return value && JSON.parse(value);
	} catch {
		return null;
	}
}

function isNotice(value: unknown): value is Notice {
	if (!value || typeof value !== "object") return false;
	const { id, revision } = value as Partial<Notice>;
	return (
		typeof id === "string" &&
		typeof revision === "number" &&
		Number.isSafeInteger(revision) &&
		revision >= 0
	);
}

/** A prompt change can come from another tab of this same owner session. */
export function postPromptNotice(revision: number) {
	const name = noticeKey();
	if (!name) return;
	const notice: Notice = { id: crypto.randomUUID(), revision };
	const channel = open(name);
	try {
		channel?.postMessage(notice);
	} catch {}
	channel?.close();
	// A Jobs page that was still mounting can read the latest revision it missed.
	try {
		const last = parse(localStorage.getItem(name));
		if (!isNotice(last) || last.revision <= revision)
			localStorage.setItem(name, JSON.stringify(notice));
	} catch {}
}

export function subscribePromptNotices(
	revision: number | null,
	receive: (revision: number | null) => void,
) {
	const name = noticeKey();
	if (!name) return () => {};
	const seen = new Set<string>();
	const accept = (value: unknown) => {
		if (!isNotice(value) || seen.has(value.id)) return;
		seen.add(value.id);
		receive(value.revision);
	};
	const channel = open(name);
	if (channel) channel.onmessage = ({ data }) => accept(data);
	const onStorage = ({ key, newValue }: StorageEvent) => {
		if (key === name) accept(parse(newValue));
	};
	addEventListener("storage", onStorage);
	try {
		const last = parse(localStorage.getItem(name));
		if (isNotice(last) && last.revision > (revision ?? -1)) {
			// A restored backup can have a lower revision than the last notice on this browser.
			seen.add(last.id);
			receive(null);
		}
	} catch {}
	return () => {
		channel?.close();
		removeEventListener("storage", onStorage);
	};
}
