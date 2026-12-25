<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import { untrack } from "svelte";
import { dialog, secondaryButton } from "#lib/components/settings/settings-styles.ts";
import { goto } from "$app/navigation";
import { page } from "$app/state";

let { report }: { report: string } = $props();
let text = $state(untrack(() => report));
let copied = $state<boolean | null>(null);
let area = $state<HTMLTextAreaElement>();

function close() {
	const url = new URL(page.url.href);
	url.searchParams.delete("report");
	void goto(url, { replace: true, reset: false });
}
async function copy() {
	try {
		await navigator.clipboard.writeText(text);
		copied = true;
	} catch {
		copied = false;
		area?.select();
	}
}
function download() {
	const link = document.createElement("a");
	link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
	link.download = "siluet-report.txt";
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

const id = $props.id();
const control = useDialog(() => ({
	id,
	open: true,
	onOpenChange: ({ open }) => {
		if (!open) close();
	},
}));
</script>

<div {...control().getBackdropProps()} class={dialog.backdrop}></div>
<div {...control().getPositionerProps()} class={dialog.positioner}>
	<div {...control().getContentProps()} class={dialog.content}>
		<h2 {...control().getTitleProps()} class={dialog.title}>Provider support report</h2>
		<p {...control().getDescriptionProps()} class={dialog.description}>
			Read this before you send it, and change anything you like. Siluet removes keys and links it
			recognizes, but can miss one.
		</p>
		<textarea
			bind:this={area}
			bind:value={text}
			class={dialog.text}
			rows="12"
			spellcheck="false"
			aria-label="Report"
		></textarea>
		<p class={dialog.description} role="status">
			{copied === null
				? ""
				: copied
					? "Copied."
					: "Copy failed. The text is selected, so copy it yourself."}
		</p>
		<div class={dialog.actions}>
			<button class={secondaryButton} type="button" onclick={close}>Close</button>
			<button class={secondaryButton} type="button" onclick={download}>Download</button>
			<button type="button" onclick={copy}>Copy</button>
		</div>
	</div>
</div>
