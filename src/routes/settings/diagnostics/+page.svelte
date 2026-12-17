<script lang="ts">
import DiagnosticLog from "#lib/components/diagnostics/DiagnosticLog.svelte";
import ReportDialog from "#lib/components/diagnostics/ReportDialog.svelte";
import ConfirmDialog from "#lib/components/settings/ConfirmDialog.svelte";
import {
	badges,
	dangerAction,
	setting,
	settingsPanel,
} from "#lib/components/settings/settings-styles.ts";
import { applyAction, enhance } from "$app/forms";
import { refreshAll } from "$app/navigation";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
let open = $state(false);
let pending = $state(false);
let error = $state<string | null>(null);
let status = $state("");
// A failure belongs to one attempt; reopening starts clean.
$effect(() => {
	if (!open) error = null;
});
</script>

<svelte:head><title>Diagnostics · Settings · Siluet</title></svelte:head>

<section class={settingsPanel} aria-label="Diagnostics">
	<div class={setting.rows}>
		<section class={setting.row} data-stack aria-labelledby="events-title">
			<div class={setting.text}>
				<div class={setting.title}>
					<h2 id="events-title">Diagnostic events</h2>
					<span class={badges[data.status.tone]}>{data.status.word}</span>
				</div>
				<p class={setting.para}>
					Siluet records redacted events about uploads and requests on this computer, so a failure
					can be explained. API keys, prompts, links, file names and paths are left out. Siluet
					never sends them anywhere.
				</p>
				<p class={setting.para}>
					Events are kept for 30 days, within 16 MiB. Signing out keeps them.
				</p>
				{#if data.status.note}
					<p class={setting.alert}>{data.status.note}</p>
				{/if}
			</div>
		</section>
		<section class={setting.row} aria-labelledby="clear-title">
			<div class={setting.text}>
				<div class={setting.title}><h2 id="clear-title" tabindex="-1">Clear diagnostics</h2></div>
				<p class={setting.para} id="clear-help">
					{data.canClear
						? "Deletes every recorded event now."
						: "Unavailable while diagnostics are unavailable for this run."}
				</p>
				<p class={setting.para} role="status">{status}</p>
			</div>
			<form
				class={setting.control}
				method="POST"
				action="?/clear"
				use:enhance={({ cancel }) => {
					if (pending || !data.canClear) return cancel();
					pending = true;
					error = null;
					status = "";
					return async ({ result }) => {
						try {
							// A sign-in redirect or an access error replaces the page.
							if (
								result.type === "redirect" ||
								(result.type === "error" &&
									typeof result.error === "object" &&
									result.error !== null &&
									"recoveryRequired" in result.error)
							) {
								pending = false;
								open = false;
								await applyAction(result);
							} else if (result.type === "success") {
								status = "Diagnostics cleared.";
								open = false;
								await refreshAll();
							} else if (result.type === "failure") {
								error =
									typeof result.data?.message === "string"
										? result.data.message
										: "Siluet could not clear diagnostics. Try again.";
								await refreshAll();
							} else {
								error = "Siluet could not clear diagnostics. Try again.";
							}
						} finally {
							pending = false;
						}
					};
				}}
			>
				<ConfirmDialog
					bind:open
					title="Clear diagnostics?"
					trigger="Clear diagnostics"
					triggerClass={dangerAction}
					disabled={!data.canClear}
					describedBy="clear-help"
					fallback="clear-title"
					confirm="Clear diagnostics"
					pendingLabel="Clearing…"
					{pending}
					{error}
				>
					<p>Siluet deletes every recorded diagnostic event on this computer.</p>
					<p>
						Events that explain a failure you have not reported yet are lost too. This cannot be
						undone.
					</p>
				</ConfirmDialog>
			</form>
		</section>
		{#if typeof data.report === "string"}
			<p class={[setting.row, setting.para]} role="status">{data.report}</p>
		{:else if data.report}
			{#key data.report}
				<ReportDialog report={data.report} />
			{/key}
		{/if}
		{#if data.state !== "unavailable"}
			<DiagnosticLog log={data.log} />
		{/if}
	</div>
</section>
