<script lang="ts">
import type { Snippet } from "svelte";
import { css } from "#styled-system/css";

let {
	ontake,
	children,
}: {
	/** Receives dropped and pasted files. Without it they go to the form's first free slot. */
	ontake?: (files: File[]) => void;
	children: Snippet;
} = $props();

let over = $state(false);

function take(event: Event, files: FileList | undefined) {
	over = false;
	if (!files?.length || !ontake) return;
	event.preventDefault();
	event.stopPropagation();
	ontake([...files]);
}
</script>

<!-- biome-ignore lint/a11y/noStaticElementInteractions: the button inside also adds files. -->
<div
	class={[
		css({ display: "grid", gap: "0.5rem", borderRadius: "8px" }),
		over &&
			css({
				outline: "2px dashed {colors.accent}",
				outlineOffset: "4px",
				background: "accentSurface",
			}),
	]}
	role="presentation"
	ondragover={(event) => {
		if (!ontake || !event.dataTransfer?.types.includes("Files")) return;
		event.preventDefault();
		over = true;
	}}
	ondragleave={() => (over = false)}
	ondrop={(event) => take(event, event.dataTransfer?.files)}
	onpaste={(event) => take(event, event.clipboardData?.files)}
>
	{@render children()}
</div>
