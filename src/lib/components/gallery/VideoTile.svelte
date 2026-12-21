<script lang="ts">
import { privateSource } from "#lib/components/media/private-media.ts";
import { css } from "#styled-system/css";

let {
	href,
	poster,
	events,
}: { href: string; poster?: boolean | string; events?: Parameters<typeof privateSource>[3] } =
	$props();
</script>

{#if poster}
	<img
		alt=""
		class={css({ gridArea: "1 / 1" })}
		decoding="async"
		{@attach privateSource(
			typeof poster === "string" ? poster : `${href}/poster`,
			"image/webp",
			"thumbnail",
			events,
		)}
	>
{/if}
<span
	aria-hidden="true"
	class={css({
		gridArea: "1 / 1",
		zIndex: 1,
		background: "surface",
		color: "ink",
		borderRadius: "full",
		padding: "0.5rem",
	})}
	>▶</span
>
