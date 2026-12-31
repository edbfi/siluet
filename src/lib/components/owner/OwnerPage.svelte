<script lang="ts">
import type { Snippet } from "svelte";
import temple from "#lib/assets/temple-at-dawn.webp";
import { css } from "#styled-system/css";
import Brand from "./Brand.svelte";

/** A page outside the studio: setup, the recovery key and sign-in. */
let { title, children }: { title: string; children: Snippet } = $props();

const entry = css({
	minHeight: "100svh",
	display: "grid",
	gridTemplateColumns: "clamp(24rem, 37vw, 36rem) minmax(0, 1fr)",
	gridTemplateRows: "auto 1fr",
	"@media (max-width: 760px)": {
		gridTemplateColumns: "minmax(0, 1fr)",
		gridTemplateRows: "auto auto 1fr",
		background: "surface",
	},
});
const identity = css({
	display: "flex",
	padding: "1.25rem clamp(1.25rem, 3vw, 3rem)",
	background: "surface",
});
const artwork = css({
	display: "grid",
	placeItems: "center",
	gridTemplateColumns: "minmax(0,1fr)",
	gridColumn: "2",
	gridRow: "1 / -1",
	padding: "clamp(1.5rem, 3vw, 4rem)",
	"& img": {
		width: "100%",
		height: "auto",
		maxHeight: "87svh",
		objectFit: "contain",
		borderRadius: "6px",
	},
	"@media (max-width: 760px)": {
		gridColumn: "1",
		gridRow: "2",
		padding: "0 1.25rem",
		"& img": {
			height: "clamp(7rem, 21svh, 13rem)",
			maxWidth: "26rem",
			objectFit: "cover",
			objectPosition: "center 35%",
		},
	},
});
const content = css({
	background: "surface",
	display: "grid",
	placeItems: "center",
	gridTemplateColumns: "minmax(0,1fr)",
	padding: "2rem clamp(1.25rem, 3vw, 3rem) clamp(2rem, 10vh, 7rem)",
	"@media (max-width: 760px)": { placeItems: "start center", padding: "1.75rem 1.25rem" },
});
</script>

<svelte:head><title>{title} · Siluet</title></svelte:head>
<main class={entry}>
	<div class={identity}>
		<Brand />
	</div>
	<div class={artwork}><img src={temple} alt="" width="1280" height="800"></div>
	<div class={content}>{@render children()}</div>
</main>
