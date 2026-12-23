import {
	type ProviderConnectionStatus,
	providerNames,
	providerStorageRepairMessage,
} from "../../../shared/providers/connections";
import { legacyToapisOrigin, toapisOrigin } from "../../../shared/providers/toapis-origin";

const statuses = {
	disconnected: { label: "Disconnected", tone: "neutral" },
	connected: { label: "Connected", tone: "success" },
	reconnect: { label: "Reconnect required", tone: "stale" },
	repair: { label: "Storage repair required", tone: "stale" },
} as const;

function connectionNote(provider: ProviderConnectionStatus) {
	switch (provider.state) {
		case "connected":
			return provider.id === "poyo" && !provider.seedream
				? { text: "Seedream 5.5 access unavailable.", alert: true }
				: null;
		case "reconnect":
			return { text: "Enter a key again to restore this connection.", alert: true };
		case "disconnected":
			return { text: "No key is saved.", alert: false };
		case "repair":
			return null;
	}
}

const activeJobs = {
	title: "Jobs still need this key.",
	text: "Replacing or removing it pauses status checks and stops downloads of their unsaved results. It also stops future submissions in any open batch, including batches waiting for cooldown or settlement. Jobs waiting for an upload slot stop, and an active upload or edit finishes using the reviewed key.",
};

/** The page reads this count with the revision, independently of the layout's job check. */
export function legacyConnection(legacyJobs?: number) {
	if (legacyJobs === undefined) return null;
	const count = legacyJobs === 1 ? "1 job still needs" : `${legacyJobs} jobs still need`;
	return {
		note: {
			text: `The key was saved for ${legacyToapisOrigin}. Reconnect to start new work.`,
			alert: false,
		},
		title: `${count} the legacy key.`,
		text: "If you replace or remove the key, jobs that need it cannot resume, even if you enter the same key again.",
		uploads:
			"Queued uploads and new requests in open batches also stop. Active uploads and edits finish with the reviewed key.",
		keep:
			legacyJobs > 0
				? "Keep the key until you finish tracking jobs, checking pending charges or refunds and downloading missing results."
				: "",
	};
}

export function connectionView(provider: ProviderConnectionStatus, neededByJobs: boolean) {
	return {
		...statuses[provider.state],
		note: connectionNote(provider),
		warning: neededByJobs ? activeJobs : null,
		keyHelp:
			provider.id === "toapis"
				? `Siluet sends the key you enter to ${toapisOrigin} for verification and stores it encrypted on this machine.`
				: `Siluet checks the key with ${providerNames[provider.id]} when you submit it and stores it encrypted on this machine.`,
		removeHelp:
			"Siluet deletes the stored key from this machine. Connect again with any valid key. Removing or replacing a key leaves existing provider links in Jobs until they expire.",
		repair: provider.state === "repair" ? providerStorageRepairMessage : null,
	};
}
