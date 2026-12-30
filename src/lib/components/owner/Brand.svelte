<svelte:options runes />

<script lang="ts">
import icon from "#lib/assets/siluet-icon.svg";
import { css } from "#styled-system/css";

const brand = css({
	fontFamily: "display",
	fontSize: "2rem",
	lineHeight: "1",
	letterSpacing: "-0.04em",
	fontWeight: 550,
	display: "inline-flex",
	alignItems: "center",
	gap: "0.7rem",
	"& span": { paddingBlockStart: "0.32rem" },
	"@container brand (max-width: 15rem)": { "& span": { display: "none" } },
	"@media (max-width:760px)": {
		fontSize: "1.65rem",
		gap: "0.45rem",
		"& img": { width: "1.875rem", height: "1.875rem" },
	},
	color: "ink",
});
</script>
<span class={brand}><img src={icon} width="34" height="34" alt=""><span>Siluet</span></span>
