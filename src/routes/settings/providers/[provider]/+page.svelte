<script lang="ts">
import { badges, dangerAction, setting } from "#lib/components/settings/settings-styles.ts";
import { sessionClient } from "#lib/shared/owner/session-client.ts";
import {
	type ProviderId,
	providerStorageRepairMessage,
} from "#lib/shared/providers/connections.ts";
import { notifyProviderChange } from "#lib/shared/providers/notices.ts";
import { legacyToapisOrigin, toapisOrigin } from "#lib/shared/providers/toapis-origin.ts";
import { providerNames } from "#lib/shared/settings/categories.ts";
import { applyAction, enhance, type SubmitFunction } from "$app/forms";
import { refreshAll } from "$app/navigation";
import type { ActionData, PageProps } from "./$types";

let { data, form }: PageProps = $props();
type Operation = "connect" | "remove";
type ConnectionFeedback = NonNullable<ActionData>;
// The page stays mounted across provider tabs, so feedback and pending work are per provider.
const feedbackByProvider = $state<Partial<Record<ProviderId, ConnectionFeedback>>>({});
const pendingByProvider = $state<Partial<Record<ProviderId, Operation>>>({});
const statuses = {
	disconnected: "Disconnected",
	connected: "Connected",
	reconnect: "Reconnect required",
	repair: "Storage repair required",
};
const tones = {
	disconnected: "neutral",
	connected: "success",
	reconnect: "stale",
	repair: "stale",
} as const;
const dateFormat = new Intl.DateTimeFormat("en", {
	dateStyle: "medium",
	timeStyle: "short",
	timeZone: "UTC",
});
const provider = $derived(data.providers.find(({ id }) => id === data.provider));
const name = $derived(providerNames[data.provider]);
const legacyJobs = $derived(data.toapis?.legacyJobs);
const showWarning = $derived(legacyJobs !== undefined || provider?.neededByJobs);
const pending = $derived(provider && pendingByProvider[provider.id]);
const feedback = $derived(
	provider && !pending
		? (feedbackByProvider[provider.id] ?? (form?.provider === provider.id ? form : null))
		: null,
);
const isSuccess = $derived(feedback?.outcome === "connected" || feedback?.outcome === "removed");
const pendingMessages = { connect: "Checking key…", remove: "Removing key…" };

function save(
	id: ProviderId,
	operation: Operation,
): SubmitFunction<ConnectionFeedback, ConnectionFeedback> {
	return ({ formElement, cancel }) => {
		if (pendingByProvider[id]) {
			cancel();
			return;
		}
		pendingByProvider[id] = operation;
		if (operation === "connect") formElement.reset();
		return async ({ result, update }) => {
			try {
				if (result.type === "success" || result.type === "failure") {
					if (result.data?.provider === id) feedbackByProvider[id] = result.data;
					if (
						result.type === "success" ||
						result.data?.outcome === "superseded" ||
						result.data?.outcome === "job-warning"
					) {
						if (result.type === "success") notifyProviderChange(sessionClient().installation, id);
						const hadFocus = formElement.contains(document.activeElement);
						await refreshAll();
						if (
							hadFocus &&
							!formElement.isConnected &&
							data.provider === id &&
							document.activeElement === document.body
						) {
							document.getElementById("connection-feedback")?.focus({ preventScroll: true });
						}
					}
				} else if (result.type === "redirect") {
					// A session that ended navigates even after a remount removed this form.
					await applyAction(result);
				} else if (formElement.isConnected) {
					await update({ navigate: false });
				}
			} finally {
				delete pendingByProvider[id];
			}
		};
	};
}
</script>

<svelte:head><title>{name} · Settings · Siluet</title></svelte:head>

{#if provider}
	{#key `${provider.id}/${data.toapis?.revision}/${legacyJobs}`}
		<div class={setting.rows}>
			<section class={setting.row} aria-labelledby="connection-title">
				<div class={setting.text}>
					<div class={setting.title}>
						<h3 id="connection-title">Connection</h3>
						<span class={badges[tones[provider.state]]}>{statuses[provider.state]}</span>
					</div>
					{#if provider.state === "connected"}
						<p class={setting.para}>
							Key last accepted
							<time datetime={new Date(provider.verifiedAt).toISOString()}
								>{dateFormat.format(provider.verifiedAt)} UTC</time
							>
						</p>
						{#if provider.id === "poyo" && !provider.seedream}
							<p class={setting.alert}>Seedream 5.5 access unavailable.</p>
						{/if}
					{:else if provider.state === "reconnect" && legacyJobs !== undefined}
						<p class={setting.para}>
							The key was saved for {legacyToapisOrigin}. Reconnect to start new work.
						</p>
					{:else if provider.state === "reconnect"}
						<p class={setting.alert}>Enter a key again to restore this connection.</p>
					{:else if provider.state === "disconnected"}
						<p class={setting.para}>No key is saved.</p>
					{/if}
				</div>
			</section>
			{#if legacyJobs !== undefined}
				<div class={setting.band}>
					<p class={setting.notice} id="job-key-warning">
						<strong
							>{legacyJobs === 1 ? "1 job still needs" : `${legacyJobs} jobs still need`} the legacy
							key.</strong
						>
						If you replace or remove the key, jobs that need it cannot resume, even if you enter the
						same key again.
						{#if provider.neededByJobs}
							Queued uploads and new requests in open batches also stop. Active uploads and edits
							finish with the reviewed key.
						{/if}
						{#if legacyJobs > 0}
							Keep the key until you finish tracking jobs, checking pending charges or refunds and
							downloading missing results.
						{/if}
					</p>
				</div>
			{:else if provider.neededByJobs}
				<div class={setting.band}>
					<p class={setting.notice} id="job-key-warning">
						<strong>Jobs still need this key.</strong>
						Replacing or removing it pauses status checks and stops downloads of their unsaved
						results. It also stops future submissions in any open batch, including batches waiting
						for cooldown or settlement. Jobs waiting for an upload slot stop, and an active upload
						or edit finishes using the reviewed key.
					</p>
				</div>
			{/if}
			<!-- Not a region: the key field alone carries the "API key" name. -->
			<div class={setting.row} data-stack>
				<div class={setting.text}>
					<div class={setting.title}><h3 id="key-title">API key</h3></div>
					<p class={setting.para} id="key-help">
						{#if data.toapis}
							Siluet sends the key you enter to {toapisOrigin} for verification and stores it
							encrypted on this machine.
						{:else}
							Siluet checks the key with {name} when you submit it and stores it encrypted on this
							machine.
						{/if}
					</p>
				</div>
				{#if provider.state === "repair"}
					<p class={setting.alert}>{providerStorageRepairMessage}</p>
				{:else}
					<form method="POST" action="?/connect" use:enhance={save(provider.id, "connect")}>
						{#if provider.neededByJobs}
							<input type="hidden" name="jobWarning" value="seen">
						{/if}
						{#if data.toapis}
							<input type="hidden" name="origin" value={toapisOrigin}>
							<input type="hidden" name="revision" value={data.toapis.revision}>
						{/if}
						{#if legacyJobs !== undefined}
							<input type="hidden" name="legacyJobs" value={legacyJobs}>
							<label class={setting.toggle}>
								<input
									type="checkbox"
									name="replaceLegacy"
									value="yes"
									required
									disabled={!!pending}
									autocomplete="off"
									aria-describedby="job-key-warning"
								>
								Replace the legacy key
							</label>
						{/if}
						<div class={setting.control}>
							<input
								id="provider-key"
								type="password"
								name="key"
								autocomplete="off"
								spellcheck="false"
								required
								placeholder={provider.state === "connected" ? "Paste a new API key" : undefined}
								readonly={!!pending}
								aria-labelledby="key-title"
								aria-describedby="key-help"
							>
							<button
								class={setting.action}
								type="submit"
								aria-disabled={!!pending}
								aria-describedby={showWarning ? "job-key-warning" : undefined}
							>
								{pending === "connect"
									? pendingMessages.connect
									: provider.state === "connected"
										? "Replace key"
										: "Connect"}
							</button>
						</div>
					</form>
				{/if}
			</div>
			{#if provider.state === "connected" ||
				provider.state === "reconnect" ||
				(provider.state === "repair" && provider.hasCredential)}
				<section class={setting.row} aria-labelledby="remove-title">
					<div class={setting.text}>
						<div class={setting.title}><h3 id="remove-title">Remove key</h3></div>
						<p class={setting.para}>
							Siluet deletes the stored key from this machine. Connect again with any valid key.
						</p>
					</div>
					<form
						class={setting.control}
						method="POST"
						action="?/remove"
						use:enhance={save(provider.id, "remove")}
					>
						{#if provider.neededByJobs}
							<input type="hidden" name="jobWarning" value="seen">
						{/if}
						<button
							class={dangerAction}
							type="submit"
							aria-disabled={!!pending}
							aria-describedby={showWarning ? "job-key-warning" : undefined}
						>
							{pending === "remove" ? pendingMessages.remove : "Remove key"}
						</button>
					</form>
				</section>
			{/if}
		</div>
		<p class={[setting.band, setting.para]} role="status" tabindex="-1" id="connection-feedback">
			{pending ? pendingMessages[pending] : isSuccess ? feedback?.message : ""}
		</p>
		<p class={[setting.band, setting.alert]} role="alert">
			{feedback && !isSuccess ? feedback.message : ""}
		</p>
	{/key}
{/if}
