import type { Activity } from "./activity";

/** Poll intervals while the tab is visible ([upload activity §3](../../../../docs/SPEC-upload-activity.md#3-activity)). */
export const activePollMs = 1000;
export const idlePollMs = 15_000;

type PollerDeps = {
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	document: {
		readonly visibilityState: DocumentVisibilityState;
		addEventListener(type: "visibilitychange", listener: () => void): void;
		removeEventListener(type: "visibilitychange", listener: () => void): void;
	};
	setTimeout: (run: () => void, ms: number) => unknown;
	clearTimeout: (timer: unknown) => void;
};

const hasWork = (activity: Activity | null) =>
	!!activity && (activity.items.length > 0 || activity.overflow > 0);

/**
 * Reads `GET /activity` for every subscriber in a tab: every second while work is active, every
 * 15 seconds while none is, and not at all while the tab is hidden. It polls once at the first
 * subscription, when the tab becomes visible, and when this tab queues (`nudge`). Polls never
 * overlap, and a failed poll keeps the last answer. The answer is forgotten when the last
 * subscriber leaves, and a response is discarded while hidden or after its subscribers leave.
 */
export function createActivityPoller(deps: PollerDeps) {
	const listeners = new Set<(activity: Activity) => void>();
	let latest: Activity | null = null;
	let timer: unknown;
	let polling = false;
	let again = false;
	// Each run of subscribers, from the first subscribe to the last unsubscribe.
	let lifecycle = 0;
	const visible = () => deps.document.visibilityState === "visible";
	const live = () => listeners.size > 0 && visible();
	function deliver(listener: (activity: Activity) => void, activity: Activity) {
		try {
			listener(activity);
		} catch (error) {
			console.error("An activity subscriber failed.", error);
		}
	}
	function stopTimer() {
		if (timer !== undefined) deps.clearTimeout(timer);
		timer = undefined;
	}
	async function poll() {
		stopTimer();
		if (!live()) return;
		if (polling) {
			again = true;
			return;
		}
		polling = true;
		const run = lifecycle;
		try {
			const response = await deps.fetch("/activity", { cache: "no-store" });
			if (response.ok) {
				const activity = (await response.json()) as Activity;
				if (run === lifecycle && live()) {
					latest = activity;
					for (const listener of [...listeners]) deliver(listener, activity);
				}
			}
		} catch {
			// The next poll tries again; the session wrapper handles a lost session.
		} finally {
			polling = false;
		}
		if (again) {
			again = false;
			return poll();
		}
		stopTimer();
		if (live())
			timer = deps.setTimeout(() => void poll(), hasWork(latest) ? activePollMs : idlePollMs);
	}
	const onVisibility = () => (visible() ? void poll() : stopTimer());
	return {
		/** Follow activity; a late subscriber gets the latest answer at once. Returns the unsubscribe. */
		subscribe(listener: (activity: Activity) => void) {
			const first = listeners.size === 0;
			listeners.add(listener);
			if (latest) deliver(listener, latest);
			if (first) {
				deps.document.addEventListener("visibilitychange", onVisibility);
				void poll();
			}
			return () => {
				if (!listeners.delete(listener) || listeners.size > 0) return;
				deps.document.removeEventListener("visibilitychange", onVisibility);
				stopTimer();
				latest = null;
				lifecycle++;
			};
		},
		/** Poll now, as after this tab queues a job. */
		nudge() {
			void poll();
		},
	};
}
export type ActivityPoller = ReturnType<typeof createActivityPoller>;

let shared: ActivityPoller | null = null;
/** The tab's one poller, shared by the activity strip and Jobs. It reads through the session `fetch`. */
export function activityPoller() {
	shared ??= createActivityPoller({
		fetch: (url, init) => fetch(url, init),
		document,
		setTimeout: (run, ms) => setTimeout(run, ms),
		clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
	});
	return shared;
}
