<script lang="ts">
import type { Snippet } from "svelte";
import { css } from "#styled-system/css";
import { afterNavigate } from "$app/navigation";

/**
 * A modal dialog above every route and error page for as long as it is rendered. Escape, a backdrop
 * click or any other close never dismisses it, and focus that leaves it goes back to `first`.
 */
let {
	titleId,
	first,
	children,
}: { titleId: string; first: () => HTMLElement | null | undefined; children: Snippet } = $props();
let dialog = $state<HTMLDialogElement>();

/** A navigation that resets focus can leave it on the dialog element itself, which gives it up too. */
const reclaim = () => {
	const active = document.activeElement;
	if (dialog?.open && (active === dialog || !dialog.contains(active))) first()?.focus();
};
afterNavigate(reclaim);
$effect(() => {
	const element = dialog;
	if (!element) return;
	// `closedby` keeps Escape and light dismiss away where the browser supports it.
	element.setAttribute("closedby", "none");
	if (!element.open) element.showModal();
	first()?.focus();
	const blockEscape = (event: KeyboardEvent) => {
		if (event.key === "Escape" && element.open) {
			event.preventDefault();
			event.stopPropagation();
		}
	};
	const keepOpen = (event: Event) => event.preventDefault();
	const reopen = () => {
		if (element.isConnected && !element.open) {
			element.showModal();
			first()?.focus();
		}
	};
	const outside = (event: FocusEvent) => {
		if (!element.contains(event.target as Node)) reclaim();
	};
	window.addEventListener("keydown", blockEscape, { capture: true });
	element.addEventListener("cancel", keepOpen);
	element.addEventListener("close", reopen);
	document.addEventListener("focusin", outside);
	return () => {
		window.removeEventListener("keydown", blockEscape, { capture: true });
		element.removeEventListener("cancel", keepOpen);
		element.removeEventListener("close", reopen);
		document.removeEventListener("focusin", outside);
	};
});

const layer = css({
	inlineSize: "min(100vw - 2rem, 34rem)",
	maxBlockSize: "calc(100dvh - 2rem)",
	overflow: "auto",
	padding: "clamp(1.25rem, 4vw, 2rem)",
	border: "1px solid {colors.line}",
	borderRadius: "12px",
	background: "surface",
	color: "ink",
	"&::backdrop": { background: "canvas" },
});
</script>

<dialog bind:this={dialog} class={layer} aria-labelledby={titleId}>{@render children()}</dialog>
