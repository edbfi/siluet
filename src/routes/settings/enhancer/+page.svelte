<script lang="ts">
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Hint from "#lib/components/settings/Hint.svelte";
import { setting, settingsPanel, switchControl } from "#lib/components/settings/settings-styles.ts";
import { control, label, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { enhance, type SubmitFunction } from "$app/forms";
import type { ActionData, PageProps } from "./$types";

let { data }: PageProps = $props();
const connected = $derived(Boolean(data.config.base));
let base = $derived(data.config.base);
let early = $derived(data.config.early);
const changed = $derived(
	connected && URL.parse(base.trim())?.href.replace(/\/+$/, "") !== data.config.base,
);
let key: HTMLInputElement;
let pending = $state(false);
let removing = $state(false);
let message = $state("");
let problem = $state("");

type Feedback = NonNullable<ActionData>;
const submit: SubmitFunction<Feedback, Feedback> = ({ cancel }) => {
	if (pending) return cancel();
	pending = true;
	message = problem = "";
	// The form has been read. Clear the key even when the save fails.
	key.value = "";
	return async ({ result, update }) => {
		await update({ reset: false });
		pending = false;
		if (result.type === "success") {
			message = result.data?.message ?? "";
			removing = false;
		} else if (result.type === "failure") problem = result.data?.message ?? "";
		else if (result.type === "error") problem = "Siluet could not update this connection.";
	};
};

const between = css({
	display: "flex",
	flexWrap: "wrap",
	alignItems: "center",
	justifyContent: "space-between",
	gap: "0.75rem",
});
const field = css({ minWidth: 0, display: "grid", gap: "0.25rem" });
</script>

<svelte:head><title>Prompt enhancer · Settings · Siluet</title></svelte:head>
<section class={settingsPanel} aria-labelledby="text-model">
	<form
		id="connection"
		method="POST"
		action="?/save"
		class={setting.rows}
		{@attach enhance(submit)}
	>
		<div class={setting.row} data-stack>
			<input type="hidden" name="revision" value={data.config.revision}>
			{#if data.source}
				<input type="hidden" name="return" value={data.source}>
			{/if}
			<div class={between}>
				<div class={setting.title}>
					<h2 id="text-model">Text model</h2>
					<Hint label="text model">
						Choose a provider that supports OpenAI chat completions.
						<a
							class={textAction}
							href="https://nano-gpt.com/"
							target="_blank"
							rel="noopener noreferrer"
							>Explore NanoGPT</a
						>
					</Hint>
				</div>
				{#if data.source}
					<a class={textAction} href={`${data.source}?enhancer`}>Back to draft</a>
				{/if}
			</div>
			<div class={setting.text}>
				<p class={setting.para}>
					Only text goes to your OpenAI-compatible provider. Images, video and audio stay here.
				</p>
				<p class={setting.para}>
					Siluet can’t see text model prices. Check with your provider.
					<Hint label="pricing">Look up what your model costs for both input and output.</Hint>
				</p>
			</div>
			<div
				class={css({
					display: "grid",
					gridTemplateColumns: "1.1fr 1fr",
					gap: "0.75rem 1rem",
					"@media (max-width: 640px)": { gridTemplateColumns: "minmax(0, 1fr)" },
				})}
			>
				<div class={field}>
					<div class={setting.title}>
						<label class={label} for="base">API base URL</label>
						<Hint label="API base URL"
							>Copy your provider’s HTTPS base URL. Keep /v1 if it’s included.</Hint
						>
					</div>
					<input
						class={control}
						id="base"
						type="url"
						name="base"
						required
						bind:value={base}
						autocomplete="off"
						spellcheck="false"
						autocapitalize="none"
						readonly={pending}
						placeholder="https://example.com/v1"
					>
				</div>
				<div class={field}>
					<div class={setting.title}>
						<label class={label} for="model">Model ID</label>
						<Hint label="Model ID"
							>Copy the exact ID from your provider’s list of text models.</Hint
						>
					</div>
					<input
						class={control}
						id="model"
						name="model"
						required
						value={data.config.model}
						autocomplete="off"
						spellcheck="false"
						autocapitalize="none"
						readonly={pending}
					>
				</div>
			</div>
			<div class={field}>
				<div class={setting.title}>
					<label class={label} for="key">API key</label>
					<Hint label="API key"
						>Create a key with your text provider. Siluet stores it encrypted on this
						computer.</Hint
					>
				</div>
				<input
					class={control}
					bind:this={key}
					type="password"
					id="key"
					name="key"
					required={!connected || changed}
					autocomplete="off"
					spellcheck="false"
					readonly={pending}
					aria-describedby="key-help"
				>
				<p id="key-help" class={setting.para}>
					{changed
						? "Enter a key for the new base URL."
						: connected
							? "Leave blank to keep the saved key."
							: "Saving won’t send a request to your provider."}
				</p>
			</div>
		</div>
		<div class={setting.row}>
			<div class={setting.text}>
				<div class={setting.title}>
					<label class={label} for="early">Show instructions before formatting</label>
					<Hint label="instructions"
						>Turn this on to give directions with your first request. You can still leave them
						blank.</Hint
					>
				</div>
				<p class={setting.para} id="early-help">
					{early
						? "Include instructions with your first request."
						: "Format first. Add instructions when reviewing the result."}
				</p>
			</div>
			<input
				id="early"
				class={switchControl}
				type="checkbox"
				role="switch"
				name="early"
				bind:checked={early}
				aria-checked={early}
				aria-describedby="early-help"
				disabled={pending}
			>
		</div>
	</form>
	<div
		class={[between, css({ borderBlockStart: "1px solid {colors.line}", paddingBlock: "1rem" })]}
	>
		{#if connected}
			<form method="POST" action="?/disconnect" {@attach enhance(submit)}>
				<input type="hidden" name="revision" value={data.config.revision}>
				<ConfirmDialog
					bind:open={removing}
					title="Disconnect this text model?"
					action="Disconnect"
					{pending}
					error={removing && problem ? problem : null}
				>
					<p>
						Siluet will remove the saved key and text model settings. Your drafts will stay here.
					</p>
				</ConfirmDialog>
			</form>
		{/if}
		<button
			class={[setting.action, css({ marginInlineStart: "auto" })]}
			type="submit"
			form="connection"
			aria-disabled={pending}
		>
			{pending && !removing ? "Saving…" : data.source ? "Save and return" : "Save"}
		</button>
	</div>
	<p class={[setting.band, setting.para]} role="status">{message}</p>
	<p class={[setting.band, setting.alert]} role="alert">{removing ? "" : problem}</p>
</section>
