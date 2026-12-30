<script lang="ts">
import { onMount } from "svelte";
import art from "#lib/assets/appearance.webp";
import Hint from "#lib/components/settings/Hint.svelte";
import { picker, setting, settingsPanel } from "#lib/components/settings/settings-styles.ts";
import { applyAppearance } from "#lib/styles/appearance.ts";

// Stored in this browser only. The root layout applies it on every load; this page applies it
// again, since another tab may have changed it since. Use Dark if the preference is missing or invalid.
const storageKey = "siluet-appearance";
const themes = [
	{ value: "system", label: "System" },
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
] as const;
let theme = $state("dark");
onMount(() => {
	try {
		const stored = localStorage.getItem(storageKey);
		theme = themes.some(({ value }) => value === stored) && stored ? stored : "dark";
	} catch {}
	applyAppearance(theme);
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

<section class={settingsPanel} aria-labelledby="theme-title">
	<fieldset class={picker.choices} aria-labelledby="theme-title" aria-describedby="theme-help">
		<legend class={setting.title}>
			<h2 id="theme-title">Theme</h2>
			<Hint label="theme">System follows your device when it switches between light and dark.</Hint>
		</legend>
		<p class={[setting.para, picker.help]} id="theme-help">Saved in this browser.</p>
		{#each themes as choice (choice.value)}
			<label class={picker.choice}>
				<span class={picker.preview} aria-hidden="true">
					{#each halves[choice.value] as half (half)}
						<i data-half={half}><i></i><img src={art} width="300" height="188" alt=""></i>
					{/each}
				</span>
				<span class={picker.name}>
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
