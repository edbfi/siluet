<script lang="ts">
import { control, label, note } from "#lib/styles/controls.ts";
import { field } from "./owner-styles.ts";

/** A new password, typed twice. The browser sends the form only once both are the same. */
let first: HTMLInputElement;
let again: HTMLInputElement;
const id = $props.id();
const compare = () =>
	again.setCustomValidity(
		again.value && again.value !== first.value ? "The two passwords are not the same." : "",
	);
</script>

<div class={field}>
	<label class={[label, field]}
		>New password<input
			bind:this={first}
			class={control}
			type="password"
			name="new-password"
			required
			autocomplete="new-password"
			aria-describedby={`${id}-hint`}
			oninput={compare}
		></label
	>
	<small id={`${id}-hint`} class={note}>Use at least 15 characters.</small>
</div>
<label class={[label, field]}
	>New password again<input
		bind:this={again}
		class={control}
		type="password"
		required
		autocomplete="new-password"
		oninput={compare}
	></label
>
