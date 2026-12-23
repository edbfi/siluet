import { onDestroy } from "svelte";
import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
import type { SessionInit } from "../owner/authenticated-fetch";
import { sessionClient } from "../owner/session-client";
import { applyInStartup } from "../owner/startup";
import { watchPromptDeletion } from "./deletion-notice";
import { clearRunAgain, hasRunAgain, promptMissing, promptsUnavailable } from "./run-again";

async function readPromptSetting(init: SessionInit) {
	try {
		const response = await fetch("/jobs/prompts/state", init);
		if (!response.ok) return null;
		const live: { enabled?: unknown; revision?: unknown; startupId?: unknown } | null =
			await response.json();
		if (
			typeof live?.enabled === "boolean" &&
			typeof live.revision === "number" &&
			Number.isSafeInteger(live.revision) &&
			typeof live.startupId === "string"
		)
			return { enabled: live.enabled, revision: live.revision, startupId: live.startupId };
	} catch {
		// An unanswered check can't authorize restoring history.
	}
	return null;
}

/** Apply a navigation's result once, or let the composer cancel it on interaction. */
export function consumePrefill<
	Prefill extends {
		message: string;
		revision?: number;
		sessionId?: string;
		startupId?: string;
		blankSettings?: boolean;
	},
>(
	read: () => Prefill | null,
	apply: (prefill: Prefill | null, message: string, continuation: boolean) => void,
	onPlainNavigation?: () => void,
) {
	let pending: AbortController | undefined;
	const cancel = () => {
		pending?.abort();
		pending = undefined;
	};
	// Only a real navigation abandons the lookup. The shallow replacement keeps this view.
	beforeNavigate(({ shallow }) => {
		if (!shallow) cancel();
	});
	onDestroy(cancel);
	afterNavigate(async ({ shallow }) => {
		if (shallow) return;
		cancel();
		const url = new URL(location.href);
		if (!hasRunAgain(url)) return onPlainNavigation?.();
		const continuation = url.pathname === "/image" && url.searchParams.has("continue");
		const prefill = read();
		const client = sessionClient();
		const { installation, remountKey } = client;
		const check = new AbortController();
		pending = check;
		// Native fragment links move focus within the same composer while validation waits.
		const current = () =>
			!check.signal.aborted &&
			!client.leaving &&
			location.origin === url.origin &&
			location.pathname === url.pathname &&
			location.search === url.search;

		// Commit the cleaned history entry before the draft can appear or a network check can wait.
		clearRunAgain(url);
		await goto(url, { shallow: true, replace: true });
		if (!current()) return;
		if (!prefill || prefill.revision === undefined) {
			pending = undefined;
			apply(prefill, prefill?.message ?? promptsUnavailable, continuation);
			return;
		}

		const { revision, sessionId, startupId } = prefill;
		const sameSession = () =>
			client.mode === "bound" &&
			client.remountKey === remountKey &&
			client.bound()?.sessionId === sessionId;
		if (!installation || !sessionId || !sameSession()) {
			pending = undefined;
			apply(null, promptsUnavailable, continuation);
			return;
		}
		const liveSession = () => current() && sameSession();
		const sessionUnchanged = client.watchSession();
		apply(null, "", continuation);

		const init: SessionInit = { cache: "no-store", signal: check.signal, siluetSession: sessionId };
		let message = promptsUnavailable;
		// An overlapping intent makes the old sample unsafe. Read once more so a committed
		// deletion gets the missing notice and a settled refusal can still use the draft.
		for (let attempt = 0; attempt < 2; attempt++) {
			const applyIfUnchanged = await watchPromptDeletion(installation, revision);
			if (!liveSession()) return;
			const live = await readPromptSetting(init);
			if (!liveSession()) return;
			if (!live) break;
			// A blank continuation contains no saved fields and works with Save prompts off.
			if (
				(!live.enabled && !(continuation && prefill.blankSettings)) ||
				live.revision !== revision ||
				live.startupId !== startupId
			) {
				message = promptMissing;
				break;
			}
			const applied = applyIfUnchanged
				? await applyInStartup(installation, startupId, () =>
						applyIfUnchanged(() => {
							if (!liveSession() || !sessionUnchanged()) return false;
							pending = undefined;
							apply(prefill, prefill.message, continuation);
							return true;
						}),
					)
				: false;
			if (applied || !liveSession()) return;
			if (applied === null) {
				message = promptMissing;
				break;
			}
			if (!sessionUnchanged()) break;
		}
		pending = undefined;
		apply(null, message, continuation);
	});

	return cancel;
}
