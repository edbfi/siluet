<script lang="ts">
import type { Snippet } from "svelte";
import Hint from "#lib/components/settings/Hint.svelte";
import { setting, switchControl } from "#lib/components/settings/settings-styles.ts";
import type { PreferenceName } from "#lib/server/preferences.ts";
import { enhance } from "$app/forms";

let {
	name,
	label,
	hint,
	enabled,
	children,
}: { name: PreferenceName; label: string; hint: string; enabled: boolean; children: Snippet } =
	$props();
let form: HTMLFormElement;
let input: HTMLInputElement;
let pending = $state(false);
let message = $state("");
let problem = $state("");
const id = $props.id();
</script>

<form
	bind:this={form}
	class={setting.row}
	method="POST"
	{@attach enhance(() => {
		pending = true;
		message = problem = "";
		return async ({ result, update }) => {
			await update({ reset: false });
			pending = false;
			if (result.type === "success") message = "Saved.";
			else problem = "Siluet could not save this setting. Try again.";
			// Show what is stored, whatever was asked.
			input.checked = enabled;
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
		<p class={setting.alert} role="alert">{problem}</p>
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
		onchange={() => form.requestSubmit()}
	>
</form>
