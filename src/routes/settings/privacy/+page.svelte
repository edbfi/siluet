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
			hint="This starts with the next job you send. Turning it off deletes every saved prompt."
			enabled={data.preferences.savePrompts}
			saved={data.savedPrompts}
		>
			Keep each job's prompt and options on this computer, encrypted. Jobs are then named by their
			prompt, and you can run them again.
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
		Your pictures, videos, attached files, jobs, history, API keys and saved prompts are encrypted
		on this computer, and open only when you sign in. A file that you download is not encrypted.
	</p>
	<p class={[setting.band, setting.para]}>
		When it starts, and once a day while it runs, Siluet asks GitHub for the newest model list.
		GitHub sees your network address, as with any website, and nothing about you or your work.
	</p>
	{#if data.offer}
		<p class={setting.band}><a href="/">Continue to studio</a></p>
	{/if}
</section>
