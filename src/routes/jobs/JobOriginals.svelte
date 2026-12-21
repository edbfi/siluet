<script lang="ts">
import PrivateExport from "#lib/components/media/PrivateExport.svelte";
import { originalFileName } from "#lib/shared/gallery/file-name.ts";
import { enhance, type SubmitFunction } from "$app/forms";
import type { PageProps } from "./$types";
import * as styles from "./jobs-styles.ts";

let {
	id,
	files,
	pending,
	remove,
	refreshHistory,
}: {
	id: string;
	files: NonNullable<PageProps["data"]["views"][string]["originals"]>;
	pending: boolean;
	remove?: SubmitFunction;
	refreshHistory: () => void;
} = $props();
// The chosen file can need attention even after its source revision is replaced.
let checkChosenFile = $state<Record<number, boolean>>({});
</script>

<p class={styles.note} id={`warning-${id}`}>
	Unverified or damaged files may be unsafe to open. Export only files you trust. Exports go to the
	Siluet machine. Remove leaves exported copies alone.
</p>
<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs a role when list markers are hidden. -->
<ul class={styles.slots} role="list" aria-label="Original files">
	{#each files as file (file.position)}
		<li>
			<fieldset aria-describedby={`warning-${id}`}>
				<legend>File {file.position} · {file.status}</legend>
				{#key file.revision}
					<PrivateExport
						bind:checkChosenFile={checkChosenFile[file.position]}
						available={file.available}
						src={`/jobs/${encodeURIComponent(id)}/original/${file.position}/${file.revision}`}
						name={originalFileName(id, file.position)}
						kind={file.kind}
						size={file.size}
						actions={styles.actions}
						status={styles.meta}
						onunavailable={refreshHistory}
						oninterrupted={refreshHistory}
					/>
				{/key}
			</fieldset>
		</li>
	{/each}
</ul>
{#if remove}
	<details>
		<summary>Remove all originals</summary>
		<p class={styles.note}>
			This deletes every original and preview for this job and stops saving. The job and any
			provider links remain. You may not be able to download the files again.
		</p>
		<form method="POST" action="?/remove" use:enhance={remove}>
			<input type="hidden" name="id" value={id}>
			<button class={styles.button} disabled={pending} type="submit" name="confirm" value="remove">
				Remove all files for this job
			</button>
		</form>
	</details>
{/if}
