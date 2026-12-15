<script lang="ts">
import type { ImageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import type { SeedreamProvider } from "#lib/shared/image-studio/seedream-options.ts";
import { css } from "#styled-system/css";
import { requestHelp } from "../studio/request-styles.ts";

let {
	guidance,
	provider,
	autoFraming,
}: { guidance: ImageReviewGuidance["seedream"]; provider: SeedreamProvider; autoFraming: boolean } =
	$props();
</script>

<div class={css({ display: "grid", gap: "0.25rem", marginBlockStart: "0.4rem" })}>
	<p class={requestHelp}>
		{guidance.order[provider]}
	</p>
	{#if provider === "poyo" && autoFraming}
		<p class={requestHelp}>
			{guidance.framing}
		</p>
	{/if}
</div>
