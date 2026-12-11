import { advancePromptRead, promptReadGeneration } from "./jobs-read";

type Notice = { id: string; revision: number };

const promptNoticeKey = (installation: string) => `siluet-prompts-${installation}`;

export function noticeKey(kind: "prompts" | "prompt-deletion" = "prompts") {
	// The authenticated client and both pages use the installation from this document.
	const installation = document.querySelector<HTMLMetaElement>(
		'meta[name="siluet-installation"]',
	)?.content;
	return installation ? `siluet-${kind}-${installation}` : null;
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

/** Keep the revision on the wire for older tabs, which require it to accept the notice. */
export function postPromptNotice(revision: number) {
	const name = noticeKey();
	if (!name) return;
	const notice: Notice = { id: crypto.randomUUID(), revision };
	const channel = open(name);
	try {
		channel?.postMessage(notice);
	} catch {}
	channel?.close();
	// Every change wakes storage-only tabs, including the first one after a backup restore.
	try {
		localStorage.setItem(name, JSON.stringify(notice));
	} catch {}
}

const seen = new Set<string>();
const listeners = new Set<() => void>();
let receiving = false;

export function revokePromptReads() {
	advancePromptRead();
	for (const receive of listeners) receive();
}

function accept(value: unknown) {
	if (!isNotice(value) || seen.has(value.id)) return;
	seen.add(value.id);
	revokePromptReads();
}

function syncStoredNotice(name: string) {
	try {
		accept(parse(localStorage.getItem(name)));
	} catch {}
}

function receivePromptNotices(name: string) {
	// Keep one receiver for the document so a pending Jobs load can outlive its view.
	if (!receiving && typeof window !== "undefined") {
		receiving = true;
		const channel = open(name);
		if (channel) channel.onmessage = ({ data }) => accept(data);
		window.addEventListener("storage", ({ key, newValue }) => {
			if (key === name) accept(parse(newValue));
		});
	}
	syncStoredNotice(name);
}

/** A Jobs request that starts after a stored notice can already read the current store. */
export function capturePromptRead(installation: string | null) {
	if (installation) receivePromptNotices(promptNoticeKey(installation));
	return promptReadGeneration;
}

export function subscribePromptNotices(receive: () => void) {
	const name = noticeKey();
	if (!name) return () => {};
	listeners.add(receive);
	receivePromptNotices(name);
	return () => {
		listeners.delete(receive);
	};
}
