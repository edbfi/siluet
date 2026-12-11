import { sessionClient } from "../owner/session-client";
import { capturePromptRead, noticeKey } from "./notices";

function lockName(key: string, revision: number) {
	return `${key}-${revision}`;
}

/**
 * Mark confirmation before the POST. A shared lock stays held until the answer or recovery
 * settles. Concurrent confirmations hold their own locks, which the browser releases on close.
 */
export async function beginPromptDeletion(revision: number, controller: AbortController) {
	const { signal } = controller;
	const key = noticeKey("prompt-deletion");
	if (!key || !navigator.locks || signal.aborted) return () => {};
	const client = sessionClient();
	const generation = client.remountKey;
	const ready = Promise.withResolvers<void>();
	const held = Promise.withResolvers<void>();
	const finish = () => {
		signal.removeEventListener("abort", finish);
		unsubscribe();
		held.resolve();
	};
	const unsubscribe = client.subscribe(() => {
		if (client.leaving || client.remountKey !== generation) controller.abort();
	});
	if (signal.aborted) {
		finish();
		return finish;
	}
	signal.addEventListener("abort", finish, { once: true });
	void navigator.locks
		.request(lockName(key, revision), { mode: "shared", signal }, async () => {
			try {
				localStorage.setItem(key, crypto.randomUUID());
			} catch {}
			ready.resolve();
			await held.promise;
		})
		.catch(() => {
			finish();
			ready.resolve();
		});
	await ready.promise;
	return finish;
}

/**
 * Take a fresh baseline. The opaque marker records a confirmation that starts and settles
 * between the two lock requests, including when restoring a backup resets the server revision.
 */
export async function watchPromptDeletion(installation: string, revision: number) {
	const key = noticeKey("prompt-deletion");
	if (!key || !navigator.locks) return null;
	const name = lockName(key, revision);
	// The shared receiver also covers deletion from an older tab with no intent lock.
	const notice = capturePromptRead(installation);
	const initial = await navigator.locks
		.request(name, { ifAvailable: true }, (lock) => {
			if (!lock) return null;
			const existing = localStorage.getItem(key);
			if (existing) return existing;
			// Reserve the marker's space before trusting the first read.
			const marker = crypto.randomUUID();
			localStorage.setItem(key, marker);
			return marker;
		})
		.catch(() => null);
	if (!initial) return null;
	return (apply: () => boolean) =>
		navigator.locks
			.request(
				name,
				{ ifAvailable: true },
				(lock) =>
					!!lock &&
					initial === localStorage.getItem(key) &&
					notice === capturePromptRead(installation) &&
					apply(),
			)
			.catch(() => false);
}
