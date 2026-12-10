<script lang="ts">
import { onMount } from "svelte";
import { applyAppearance } from "#lib/shared/styles/appearance.ts";

// Stored in this browser only; the root layout applies it on every load.
const storageKey = "siluet-appearance";
const themes = [
	{ value: "system", label: "System" },
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
] as const;
let theme = $state("system");
onMount(() => {
	try {
		theme = localStorage.getItem(storageKey) ?? "system";
	} catch {}
});
function choose(value: string) {
	theme = value;
	applyAppearance(value);
	try {
		localStorage.setItem(storageKey, value);
	} catch {}
}

const halves = { system: ["light", "dark"], light: ["light"], dark: ["dark"] };
</script>

<svelte:head><title>Appearance · Settings · Siluet</title></svelte:head>

<section class="studio-panel settings__panel" aria-labelledby="theme-title">
	<fieldset class="theme-picker__choices" aria-describedby="theme-help">
		<legend class="settings__title"><h2 id="theme-title">Theme</h2></legend>
		<p class="settings__para theme-picker__help" id="theme-help">
			Saved in this browser. System follows your device's light or dark setting.
		</p>
		{#each themes as choice (choice.value)}
			<label class="theme-picker__choice">
				<span class="theme-picker__preview" aria-hidden="true">
					<i></i>
					{#each halves[choice.value] as half (half)}
						<i data-half={half}><i></i><i></i></i>
					{/each}
				</span>
				<span class="theme-picker__name">
					<input
						type="radio"
						name="appearance"
						value={choice.value}
						checked={theme === choice.value}
						onchange={() => choose(choice.value)}
					>
					{choice.label}
				</span>
			</label>
		{/each}
	</fieldset>
</section>
