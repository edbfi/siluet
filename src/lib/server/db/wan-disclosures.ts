import type { Installation } from "./installation";

type Slot = { position: number; role: "primary" | "alternate" };

type Disclosure = {
	pending: number;
	listeners: Set<(changed?: (slot: Slot) => boolean) => void>;
};

// The owner-facing installation and the Save worker share this connection.
const active = new WeakMap<Installation["use"], Map<string, Disclosure>>();
const failures = new WeakMap<Installation["use"], Map<string, number>>();
type Cleanup = (reason: "retry" | "cutoff") => void;
const cleanup = new WeakMap<Installation["use"], Cleanup>();

export function onWanExclusionCleanup({ use }: Installation, schedule: Cleanup) {
	cleanup.set(use, schedule);
	return () => {
		if (cleanup.get(use) === schedule) cleanup.delete(use);
	};
}

export function wanCutoffSaved({ use }: Installation) {
	cleanup.get(use)?.("cutoff");
}

function disclosure({ use }: Installation, id: string) {
	let jobs = active.get(use);
	if (!jobs) {
		jobs = new Map();
		active.set(use, jobs);
	}
	let job = jobs.get(id);
	if (!job) {
		job = { pending: 0, listeners: new Set() };
		jobs.set(id, job);
	}
	return job;
}

function release(installation: Installation, id: string, job: Disclosure) {
	if (!job.pending && !job.listeners.size) active.get(installation.use)?.delete(id);
}

export function watchWanDisclosures(
	installation: Installation,
	id: string,
	close: () => void,
	slot?: Slot,
) {
	const job = disclosure(installation, id);
	const listener = (changed?: (slot: Slot) => boolean) => {
		if (!slot || !changed || changed(slot)) close();
	};
	job.listeners.add(listener);
	return () => {
		if (job.listeners.delete(listener)) release(installation, id, job);
	};
}

export function revokeWanDisclosures(
	installation: Installation,
	id: string,
	changed?: (slot: Slot) => boolean,
) {
	const job = active.get(installation.use)?.get(id);
	if (!job) return;
	for (const close of [...job.listeners]) {
		try {
			close(changed);
		} catch {
			// A disconnected browser must not prevent other closures or storage.
		}
	}
}

export function holdWanRedirects(installation: Installation, id: string) {
	const job = disclosure(installation, id);
	job.pending++;
	revokeWanDisclosures(installation, id);
	return (failedUntil?: number) => {
		job.pending--;
		release(installation, id, job);
		// A later successful report can describe a different redirect.
		if (failedUntil === undefined) return;
		let failed = failures.get(installation.use);
		if (!failed) {
			failed = new Map();
			failures.set(installation.use, failed);
		}
		failed.set(id, Math.max(failed.get(id) ?? 0, failedUntil));
		cleanup.get(installation.use)?.("retry");
	};
}

export function wanDisclosureHeld(installation: Installation, id: string) {
	const job = active.get(installation.use)?.get(id);
	return !!job?.pending || wanExclusionFailed(installation, id);
}

export function wanExclusionFailed(installation: Installation, id: string) {
	return failures.get(installation.use)?.has(id) ?? false;
}

export function hasFailedWanExclusions(installation: Installation) {
	return !!failures.get(installation.use)?.size;
}

// Drop the runtime hold only after a successful durable cutoff. Expiry alone does not end it,
// because a renewed link can still be saved.
export async function sweepWanDisclosures(
	installation: Installation,
	close: (id: string, end: number) => Promise<void>,
) {
	const failed = failures.get(installation.use);
	if (!failed) return;
	for (const [id, end] of failed) {
		try {
			await close(id, end);
			failed.delete(id);
		} catch {
			// A refused row must not stop other jobs from getting durable cutoffs.
		}
	}
}
