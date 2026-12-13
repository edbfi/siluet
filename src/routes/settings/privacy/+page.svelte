<script lang="ts">
import { untrack } from "svelte";
import ConfirmDialog from "#lib/components/settings/ConfirmDialog.svelte";
import {
	secondaryAction,
	setting,
	settingsPanel,
	switchControl,
} from "#lib/components/settings/settings-styles.ts";
import { beginPromptDeletion } from "#lib/shared/prompts/deletion-notice.ts";
import { postPromptNotice } from "#lib/shared/prompts/notices.ts";
import {
	dialogBody,
	type PromptIntent,
	type PromptsView,
	promptCopy,
	promptMessages,
	recoveredPrompts,
	savedCount,
} from "#lib/shared/prompts/privacy.ts";
import { type ActionResult, applyAction, enhance, type SubmitFunction } from "$app/forms";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
// The stored values and revisions this tab last saw. A save or a conflict updates them in place.
let stored = $state.raw(untrack(() => ({ enabled: data.enabled, revision: data.revision })));
let enabled = $state(untrack(() => data.enabled));
let prompts = $state.raw<PromptsView>(untrack(() => data.prompts));
let promptsOn = $state(untrack(() => data.prompts.enabled));
let status = $state<string | null>(null);
let pending = $state(false);
let promptPending = $state(false);
let dialogOpen = $state(false);
let dialogCount = $state<number | null>(null);
let dialogError = $state<string | null>(null);
let rowError = $state<string | null>(null);
let element: HTMLFormElement;
let promptsElement = $state<HTMLFormElement>();
let promptSwitch = $state<HTMLInputElement>();
$effect(() => {
	// A load brings the stored values.
	stored = { enabled: data.enabled, revision: data.revision };
	enabled = data.enabled;
	prompts = data.prompts;
	promptsOn = data.prompts.enabled;
});

type StoredState = {
	enabled: boolean;
	revision: number;
	prompts: Pick<PromptsView, "enabled" | "revision" | "count" | "state" | "remains"> | null;
};
async function readState(signal?: AbortSignal): Promise<StoredState | null> {
	const response = await fetch("/settings/privacy/state", { cache: "no-store", signal }).catch(
		() => null,
	);
	const value: Partial<StoredState> | null = response?.ok
		? await response.json().catch(() => null)
		: null;
	if (
		typeof value?.enabled !== "boolean" ||
		typeof value.revision !== "number" ||
		!Number.isSafeInteger(value.revision)
	)
		return null;
	const row = value.prompts;
	const valid =
		row &&
		typeof row.enabled === "boolean" &&
		typeof row.remains === "boolean" &&
		Number.isSafeInteger(row.revision) &&
		(row.count === null || Number.isSafeInteger(row.count));
	return { enabled: value.enabled, revision: value.revision, prompts: valid ? row : null };
}
const readStored = async () => {
	const current = await readState();
	return current && { enabled: current.enabled, revision: current.revision };
};

/** A sign-in redirect or an access error replaces the page. */
const replacesPage = (result: ActionResult) =>
	result.type === "redirect" ||
	(result.type === "error" &&
		typeof result.error === "object" &&
		result.error !== null &&
		"recoveryRequired" in result.error);

let opening = $state(false);
/**
 * Opening re-reads the count first, so the dialog's description holds it when the dialog mounts
 * and is announced. A read that fails or takes over two seconds leaves the count out; the dialog
 * opens even at zero, unless the owner turned the switch back on meanwhile. Until it opens, no
 * Save prompts action or Continue starts.
 */
async function openDialog() {
	if (opening || dialogOpen) return;
	opening = true;
	try {
		const current = await readState(AbortSignal.timeout(2000)).catch(() => null);
		if (promptsOn || promptPending) return;
		dialogError = null;
		dialogCount = current?.prompts?.count ?? null;
		dialogOpen = true;
	} finally {
		opening = false;
	}
}

function showPrompts(next: PromptsView) {
	prompts = next;
	promptsOn = next.enabled;
}

/**
 * Another tab's change moved the revision an action sent: anything but this action's own turn-off.
 */
const movedElsewhere = (
	sent: number,
	current: Pick<PromptsView, "enabled" | "revision">,
	off: boolean,
) => current.revision !== sent && !(off && !current.enabled);

/** An off revision hides prompts even if deleting its files still needs a retry. */
function notifyPromptChange(
	intent: PromptIntent,
	sent: number,
	current: Pick<PromptsView, "enabled" | "revision">,
	done: boolean,
) {
	if (
		(intent === "sweep" && done) ||
		(intent === "off" && (current.revision > sent || (done && !current.enabled)))
	)
		postPromptNotice(current.revision);
}

/**
 * The answer to a Save prompts action, from the page or the dialog, what it asked and the
 * revision it sent.
 */
async function settlePrompts(
	result: ActionResult,
	fromDialog: boolean,
	intent: PromptIntent,
	sent: number,
) {
	const answer = (
		(result.type === "success" || result.type === "failure") && result.data ? result.data : {}
	) as { prompts?: PromptsView; message?: string };
	if (answer.prompts) {
		showPrompts(answer.prompts);
		const saved = result.type === "success";
		if (result.status !== 409) notifyPromptChange(intent, sent, answer.prompts, saved);
		if (saved) {
			rowError = null;
			status = answer.message ?? "Saved.";
			if (fromDialog) dialogOpen = false;
		} else if (fromDialog) {
			// A refusal, such as a change in another tab, shows the count read now; confirming again
			// is a fresh confirmation.
			if (result.type === "failure" && result.status === 409) dialogCount = answer.prompts.count;
			dialogError = answer.message ?? null;
		} else rowError = answer.message ?? null;
		return;
	}
	// With no stored value in the answer the change may still have committed, so read it.
	const current = await readState();
	if (!current?.prompts) {
		const message =
			"Siluet could not confirm whether this setting was saved. Reload Settings to check.";
		if (fromDialog) dialogError = message;
		else status = message;
		return;
	}
	showPrompts({ ...prompts, ...current.prompts });
	// A turn-off or Delete now is done only once its deletion is; a turn-on once storing is on.
	const recovered = recoveredPrompts(intent, current.prompts);
	notifyPromptChange(intent, sent, current.prompts, recovered.done);
	if (recovered.done) {
		if (fromDialog) dialogOpen = false;
		rowError = null;
		status = "Saved.";
		return;
	}
	// A change in another tab shows as a conflict, with the count read now in the dialog.
	const moved = movedElsewhere(sent, current.prompts, intent === "off");
	if (moved && fromDialog) dialogCount = current.prompts.count;
	const message = moved ? promptMessages.stale : recovered.message;
	if (fromDialog) dialogError = message;
	else rowError = message;
}

const promptsEnhance: SubmitFunction = async ({ formData, submitter, cancel, controller }) => {
	if (promptPending || opening) return cancel();
	const action = submitter instanceof HTMLElement ? submitter.dataset.action : undefined;
	const fromDialog = dialogOpen;
	const sent = prompts.revision;
	formData.set("promptsRevision", String(sent));
	// The dialog's confirm and Delete now delete; the switch turned on asks for storing.
	const intent: PromptIntent =
		action === "sweep" ? "sweep" : !(fromDialog || action === "delete") && promptsOn ? "on" : "off";
	if (intent === "on") formData.set("prompts", "on");
	else if (intent === "off") formData.set("confirm", "delete");
	promptPending = true;
	// A new answer replaces the last one: an earlier "Saved." or error never sits beside this one.
	status = null;
	rowError = null;
	if (fromDialog) dialogError = null;
	const finishDeletion = intent === "off" ? await beginPromptDeletion(sent, controller) : undefined;
	if (controller.signal.aborted) {
		promptPending = false;
		return cancel();
	}
	return async ({ result }) => {
		try {
			if (replacesPage(result)) {
				dialogOpen = false;
				return await applyAction(result);
			}
			await settlePrompts(result, fromDialog, intent, sent);
		} finally {
			finishDeletion?.();
			promptPending = false;
		}
	};
};

const offerEnhance: SubmitFunction = async ({ formData, cancel, controller }) => {
	if (pending || promptPending || opening) return cancel();
	// Turning Save prompts off asks first, normally with the zero-count copy.
	if (!promptsOn && !dialogOpen) {
		cancel();
		void openDialog();
		return;
	}
	// Only the dialog's confirm turns Save prompts off; Continue outside it keeps it on.
	const fromDialog = dialogOpen;
	const choice = { cleaning: enabled, prompts: !fromDialog };
	const offRevision = prompts.revision + Number(prompts.enabled);
	const sent = { cleaning: stored.revision, prompts: prompts.revision };
	formData.set("cleaningRevision", String(sent.cleaning));
	formData.set("promptsRevision", String(sent.prompts));
	if (choice.cleaning) formData.set("cleaning", "on");
	if (choice.prompts) formData.set("prompts", "on");
	else formData.set("confirm", "delete");
	pending = true;
	promptPending = true;
	status = null;
	rowError = null;
	if (fromDialog) dialogError = null;
	const finishDeletion = fromDialog
		? await beginPromptDeletion(sent.prompts, controller)
		: undefined;
	if (controller.signal.aborted) {
		pending = false;
		promptPending = false;
		return cancel();
	}
	/** A failure goes where the creator is looking: in the dialog, or under the row. */
	const fail = (message: string) => {
		if (fromDialog) dialogError = message;
		else rowError = message;
	};
	return async ({ result }) => {
		try {
			if (replacesPage(result)) {
				if (fromDialog && result.type === "redirect" && result.location === "/")
					postPromptNotice(offRevision);
				dialogOpen = false;
				return await applyAction(result);
			}
			const answer = (result.type === "failure" && result.data ? result.data : {}) as {
				cleaning?: { enabled: boolean; revision: number };
				prompts?: PromptsView;
				message?: string;
			};
			if (answer.cleaning && answer.prompts) {
				if (fromDialog && result.status !== 409)
					notifyPromptChange("off", sent.prompts, answer.prompts, false);
				// Both rows and their switches show what is stored, as a failed turn-on left it. A
				// refusal in the dialog shows the count read now; confirming again is a fresh
				// confirmation. A conflict on Save prompts alone keeps the owner's cleaning choice.
				const cleaningKept =
					result.type === "failure" &&
					result.status === 409 &&
					answer.cleaning.revision === sent.cleaning;
				stored = answer.cleaning;
				if (!cleaningKept) enabled = stored.enabled;
				showPrompts(answer.prompts);
				if (fromDialog && result.type === "failure" && result.status === 409)
					dialogCount = answer.prompts.count;
				fail(answer.message ?? "Siluet could not save this setting. Try again.");
				return;
			}
			// With no stored values in the answer the save may still have committed, so read them.
			const current = await readState();
			if (!current) {
				fail("Siluet could not confirm whether this setting was saved. Reload Settings to check.");
				return;
			}
			stored = { enabled: current.enabled, revision: current.revision };
			if (current.prompts) prompts = { ...prompts, ...current.prompts };
			// Show the stored state, retaining an unsaved cleaning choice only on a prompt conflict.
			promptsOn = prompts.enabled;
			// A deletion left unfinished is a failure, even with both settings as chosen.
			const deleting = current.prompts?.state === "deleting";
			if (fromDialog && current.prompts)
				notifyPromptChange("off", sent.prompts, current.prompts, !deleting);
			const committed =
				current.enabled === choice.cleaning &&
				current.prompts?.enabled === choice.prompts &&
				!deleting;
			if (committed) {
				enabled = stored.enabled;
				dialogOpen = false;
				status = "Saved.";
				return;
			}
			// A prompt-only conflict leaves the chosen cleaning value available to confirm again,
			// just as a received 409 does. A committed turn-off also commits cleaning atomically.
			const promptConflict =
				!!current.prompts &&
				current.prompts.revision !== sent.prompts &&
				(movedElsewhere(sent.prompts, current.prompts, !choice.prompts) ||
					current.enabled !== choice.cleaning);
			const cleaningConflict =
				current.revision !== sent.cleaning && current.enabled !== choice.cleaning;
			const moved = promptConflict || cleaningConflict;
			enabled =
				promptConflict && current.revision === sent.cleaning ? choice.cleaning : stored.enabled;
			if (moved && fromDialog) dialogCount = prompts.count;
			fail(
				moved
					? promptMessages.stale
					: deleting
						? promptMessages[choice.prompts ? "on" : "off"]
						: (answer.message ?? "Siluet could not save this setting. Try again."),
			);
		} finally {
			finishDeletion?.();
			pending = false;
			promptPending = false;
		}
	};
};

const remainsShown = $derived(prompts.remains && prompts.enabled);
const countText = $derived(
	prompts.enabled && prompts.state === "unavailable"
		? promptCopy.unavailable
		: prompts.state === "deleting"
			? promptCopy.deleting
			: prompts.count === null
				? "Siluet couldn't count the saved prompts."
				: savedCount(prompts.count),
);
</script>

{#snippet promptDialog()}
	<ConfirmDialog
		bind:open={dialogOpen}
		title={promptCopy.title}
		confirm={promptCopy.confirm}
		pendingLabel={promptCopy.pending}
		pending={promptPending}
		error={dialogError}
		returnFocus={() => promptSwitch ?? null}
		onCancel={() => {
			// Cancel leaves storing as stored: on, unless it is already off.
			promptsOn = prompts.enabled;
		}}
	>
		<p>{dialogBody(dialogCount)}</p>
	</ConfirmDialog>
{/snippet}

<svelte:head><title>Privacy · Settings · Siluet</title></svelte:head>
<section class={settingsPanel} aria-label="Privacy">
	<div class={setting.rows}>
		<form
			method="POST"
			action="?/cleaning"
			bind:this={element}
			use:enhance={({ cancel }) => {
				// In the offer, only Continue saves.
				if (data.offer) return cancel();
				pending = true;
				return async ({ result }) => {
					// A sign-in redirect or an access error replaces the page. Any other error, a lost
					// answer included, may follow a committed save, so the setting is read below.
					if (replacesPage(result)) {
						pending = false;
						return applyAction(result);
					}
					const saved = (
						(result.type === "success" || result.type === "failure") && result.data
							? result.data
							: {}
					) as { enabled?: boolean; revision?: number; message?: string };
					if (typeof saved.revision === "number") {
						stored = { enabled: !!saved.enabled, revision: saved.revision };
						enabled = stored.enabled;
						status = saved.message ?? null;
						pending = false;
						return;
					}
					const current = await readStored();
					pending = false;
					if (!current) {
						status =
							"Siluet could not confirm whether this setting was saved. Reload Settings to check.";
						return;
					}
					// The stored value matches the choice: saved, or already stored.
					const committed = current.enabled === enabled;
					stored = current;
					enabled = stored.enabled;
					status = committed
						? "Saved."
						: (saved.message ?? "Siluet could not save this setting. Try again.");
				};
			}}
		>
			<input type="hidden" name="expectedRevision" value={stored.revision}>
			<div class={setting.row}>
				<div class={setting.text}>
					<div class={setting.title}>
						<h2 id="metadata-title">Remove metadata before upload</h2>
					</div>
					<p id="attached-files-effect" class={setting.para}>
						{#if enabled}
							Siluet sends only a cleaned private copy, without location, camera, authorship or
							AI-source tags. An embedded color profile stays; its creator, copyright and device
							fields can survive.
						{:else}
							Siluet sends each file exactly as attached, including that metadata. Files are still
							checked on this computer first.
						{/if}
					</p>
					<p id="attached-files-review" class={setting.para}>
						Changing this needs a new Review; jobs already queued keep the file they reviewed.
					</p>
				</div>
				<label class={setting.toggle}>
					<input
						class={switchControl}
						type="checkbox"
						role="switch"
						aria-checked={enabled}
						name="enabled"
						bind:checked={enabled}
						aria-labelledby="metadata-title"
						aria-describedby="attached-files-effect attached-files-review"
						disabled={pending}
						onchange={() => {
							if (!data.offer) element.requestSubmit();
						}}
					>
					<span aria-hidden="true">{enabled ? "On" : "Off"}</span>
				</label>
			</div>
		</form>
		<form method="POST" action="?/prompts" bind:this={promptsElement} use:enhance={promptsEnhance}>
			<div class={setting.row}>
				<div class={setting.text}>
					<div class={setting.title}><h2 id="prompts-title">Save prompts</h2></div>
					<p id="prompts-effect" class={setting.para}>{promptCopy.effect}</p>
					<p id="prompts-count" class={setting.para}>{countText}</p>
					{#if remainsShown}
						<p id="prompts-remains" class={setting.para}>{promptCopy.remains}</p>
					{/if}
					{#if rowError}
						<p class={setting.alert} role="alert">{rowError}</p>
					{/if}
					{#if prompts.state === "deleting" || remainsShown}
						<div class={setting.control}>
							<button
								type="submit"
								class={secondaryAction}
								data-action={prompts.enabled ? "sweep" : "delete"}
								formaction={prompts.enabled ? "?/sweep" : "?/prompts"}
								aria-disabled={promptPending || opening}
							>
								Delete now
							</button>
						</div>
					{/if}
				</div>
				<label class={setting.toggle}>
					<input
						class={switchControl}
						type="checkbox"
						role="switch"
						aria-checked={promptsOn}
						bind:checked={promptsOn}
						bind:this={promptSwitch}
						aria-labelledby="prompts-title"
						aria-describedby={remainsShown
							? "prompts-effect prompts-count prompts-remains"
							: "prompts-effect prompts-count"}
						disabled={promptPending}
						onchange={() => {
							rowError = null;
							if (data.offer) return;
							if (promptsOn) promptsElement?.requestSubmit();
							else void openDialog();
						}}
					>
					<span aria-hidden="true">{promptsOn ? "On" : "Off"}</span>
				</label>
			</div>
			{#if !data.offer}
				{@render promptDialog()}
			{/if}
		</form>
	</div>
	{#if data.offer}
		<form class={setting.band} method="POST" action="?/offer" use:enhance={offerEnhance}>
			{@render promptDialog()}
			<button class={setting.action} type="submit" disabled={pending || promptPending || opening}>
				Continue to studio
			</button>
		</form>
	{/if}
	<p class={[setting.para, setting.band]} role="status">{status ?? ""}</p>
</section>
