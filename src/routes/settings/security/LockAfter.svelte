<script lang="ts">
import Select from "#lib/components/Select.svelte";
import { setting } from "#lib/components/settings/settings-styles.ts";
import { type LockAfter, lockAfterChoices } from "#lib/core/contract.ts";
import { css } from "#styled-system/css";

/** How long the studio may go unused. A choice is saved at once. */
let { minutes }: { minutes: LockAfter } = $props();
let stored = $derived(minutes);
let chosen = $derived(stored);
let message = $state("");
let problem = $state("");
let last: Promise<unknown> = Promise.resolve();

const names: Record<LockAfter, string> = { 15: "15 minutes", 60: "1 hour", 480: "8 hours" };
const address = "/settings/security/lock-after";

// In the order they were made, so the last choice is the one that is kept.
function save(next: LockAfter) {
	chosen = next;
	message = problem = "";
	last = last.then(async () => {
		const response = await fetch(address, { method: "PUT", body: JSON.stringify(next) }).catch(
			() => null,
		);
		if (response?.ok) stored = next;
		if (chosen !== next) return;
		if (response?.ok) message = "Saved.";
		else {
			chosen = stored;
			problem = "Siluet could not save this setting. Try again.";
		}
	});
}
</script>

<section class={setting.row} aria-labelledby="lock-after-title">
	<div class={setting.text}>
		<div class={setting.title}><h2 id="lock-after-title">Lock after</h2></div>
		<p class={setting.para} id="lock-after-help">
			When nobody has used Siluet for this long, it finishes sent jobs for up to 1 hour and locks.
			Drafts stay in their tabs. Editing a draft does not count as use.
		</p>
		<p class={setting.para} role="status">{message}</p>
		<p class={setting.alert} role="alert">{problem}</p>
	</div>
	<div class={css({ minInlineSize: "9rem" })}>
		<Select
			aria-labelledby="lock-after-title"
			aria-describedby="lock-after-help"
			value={chosen}
			onchange={({ currentTarget }) => save(Number(currentTarget.value) as LockAfter)}
		>
			{#each lockAfterChoices as choice (choice)}
				<option value={choice}>{names[choice]}</option>
			{/each}
		</Select>
	</div>
</section>
