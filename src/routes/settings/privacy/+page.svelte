<script lang="ts">
import { setting, settingsPanel } from "#lib/components/settings/settings-styles.ts";
import type { PageProps } from "./$types";
import PreferenceSwitch from "./PreferenceSwitch.svelte";

let { data }: PageProps = $props();
</script>

<svelte:head><title>Privacy · Settings · Siluet</title></svelte:head>
<section class={settingsPanel} aria-label="Privacy">
	<div class={setting.rows}>
		<PreferenceSwitch
			name="savePrompts"
			label="Save prompts"
			hint="Turn this off to delete saved prompts and options from this studio."
			enabled={data.preferences.savePrompts}
		>
			Keep each job's prompt and options on this computer, so you can run it again.
		</PreferenceSwitch>
		<PreferenceSwitch
			name="cleanImages"
			label="Remove metadata from images"
			hint="Only the upload changes. Your original files stay as they are."
			enabled={data.preferences.cleanImages}
		>
			Remove location, camera and author details from images before they are uploaded. Video and
			audio files are sent as they are.
		</PreferenceSwitch>
		<PreferenceSwitch
			name="creativeSuggestions"
			label="Creative suggestions"
			hint="Get three ideas for tone, scene and pacing or composition."
			enabled={data.preferences.creativeSuggestions}
		>
			Ask your text model for ideas and reopen prompts from completed or failed jobs for review.
		</PreferenceSwitch>
	</div>
	<p class={[setting.band, setting.para]}>
		When it starts, and once a day while it runs, Siluet asks GitHub for the newest model list.
		GitHub sees your network address, as with any website, and nothing about you or your work.
	</p>
	{#if data.offer}
		<p class={setting.band}><a href="/">Continue to studio</a></p>
	{/if}
</section>
