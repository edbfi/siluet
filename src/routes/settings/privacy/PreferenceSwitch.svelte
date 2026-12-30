<script lang="ts">
import { type Snippet, tick } from "svelte";
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Hint from "#lib/components/settings/Hint.svelte";
import { dangerAction, setting, switchControl } from "#lib/components/settings/settings-styles.ts";
import type { PreferenceName } from "#lib/server/preferences.ts";
import { css } from "#styled-system/css";
import { enhance } from "$app/forms";
import { refreshAll } from "$app/navigation";

let {
	name,
	label,
	hint,
	enabled,
	saved,
	children,
}: {
	name: PreferenceName;
	label: string;
	hint: string;
	enabled: boolean;
	/**
	 * For the setting that deletes saved prompts when it is turned off, which is always asked about:
	 * how many jobs had one when the page was read. Some can be left from before.
	 */
	saved?: number;
	children: Snippet;
} = $props();
let form: HTMLFormElement;
let input: HTMLInputElement;
let pending = $state(false);
let message = $state("");
let problem = $state("");
let asking = $state(false);
const id = $props.id();
</script>

<form
	bind:this={form}
	class={setting.row}
	method="POST"
	{@attach enhance(({ cancel, formData }) => {
		if (pending) return cancel();
		pending = true;
		message = problem = "";
		const deleting = asking;
		// The question was about "off", whatever the switch shows by now.
		if (deleting) formData.delete("value");
		return async ({ result, update }) => {
			if (result.type !== "error") await update({ reset: false });
			// The studio answered, so show what it did all the same.
			else if (result.status) await refreshAll();
			pending = false;
			if (result.type === "success") message = deleting ? "Saved prompts were deleted." : "Saved.";
			else if (deleting) problem = "The saved prompts were not deleted. Try again.";
			else problem = "Siluet could not save this setting. Try again.";
			if (deleting && result.type !== "success") return;
			asking = false;
			// Show what is stored, whatever was asked.
			input.checked = enabled;
			// The button that opened the question can be gone.
			if (deleting) void tick().then(() => input.focus());
		};
	})}
>
	<input type="hidden" name="name" value={name}>
	<div class={setting.text}>
		<div class={setting.title}>
			<h2 id={`${id}-label`}>{label}</h2>
			<Hint {label}>{hint}</Hint>
		</div>
		<p class={setting.para} id={`${id}-help`}>{@render children()}</p>
		<p class={setting.para} role="status">{message}</p>
		{#if !asking}
			<p class={setting.alert} role="alert">{problem}</p>
		{/if}
		{#if saved && !enabled}
			<p class={setting.para}>
				Saving is off, but {saved === 1 ? "1 job" : `${saved} jobs`} from before still
				{saved === 1 ? "has its" : "have their"} prompt.
			</p>
		{/if}
		{#if saved !== undefined && (enabled || saved || asking)}
			<ConfirmDialog
				bind:open={
					() => asking,
					(open) => {
						asking = open;
						problem = "";
						if (!open) input.checked = enabled;
					}
				}
				title="Delete saved prompts?"
				action="Delete saved prompts"
				trigger={enabled
					? null
					: [dangerAction, css({ justifySelf: "start", marginBlockStart: "0.35rem" })]}
				{pending}
				error={problem || null}
			>
				<p>
					{enabled ? "Siluet stops saving prompts and deletes" : "Siluet deletes"} every saved
					prompt with its options. The jobs and their files stay. This cannot be undone.
				</p>
			</ConfirmDialog>
		{/if}
	</div>
	<input
		bind:this={input}
		class={switchControl}
		type="checkbox"
		role="switch"
		name="value"
		checked={enabled}
		aria-checked={enabled}
		aria-labelledby={`${id}-label`}
		aria-describedby={`${id}-help`}
		aria-disabled={pending}
		onclick={(event) => {
			if (pending) event.preventDefault();
		}}
		onchange={() => {
			if (saved !== undefined && !input.checked) asking = true;
			else form.requestSubmit();
		}}
	>
</form>
