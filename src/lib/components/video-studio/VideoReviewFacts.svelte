<script lang="ts">
import * as style from "#lib/components/studio/review-styles.ts";
import { fileUploadRoutes } from "#lib/shared/image-studio/file-edit.ts";
import type { PriceCopy } from "#lib/shared/image-studio/price-copy.ts";
import { isToapisHappyWanReference } from "#lib/shared/media-catalog/happywan-reference.ts";
import { isHappyWanReference } from "#lib/shared/media-catalog/poyo-happywan.ts";
import type { VideoComposerRow } from "#lib/shared/media-catalog/queue-row.ts";
import { isWan26Generation } from "#lib/shared/media-catalog/toapis-wan26.ts";
import type { SeedanceReferenceKind } from "#lib/shared/video-studio/seedance-references.ts";
import { cx } from "#styled-system/css";
import type { Operation } from "./released.ts";
import type { VideoReview } from "./review.ts";
import VideoEstimate from "./VideoEstimate.svelte";

let {
	reviewed,
	operationKey,
	videoFiles,
	editing,
	guidance,
	clips,
	listRates,
	priceCopy,
	seedanceReferences,
	newUploads,
	flashBlocked,
}: {
	reviewed: VideoReview;
	operationKey: VideoComposerRow["key"] | Operation["key"];
	videoFiles: { extending: boolean; localFlash: boolean; usesMp4: boolean; localVideo: boolean };
	editing: boolean;
	guidance: boolean;
	/** What the list of links is called when it holds clips or sounds. */
	clips?: string;
	listRates: string;
	priceCopy: PriceCopy;
	seedanceReferences: SeedanceReferenceKind | null;
	newUploads: number;
	flashBlocked: boolean;
} = $props();

const { extending, localFlash, usesMp4, localVideo } = $derived(videoFiles);
const uploadsWord = (count: number) => `${count} upload${count === 1 ? "" : "s"}`;
</script>

{#if newUploads}
	<p id="video-uploads">
		{reviewed.provisional ? "Up to " : ""}{uploadsWord(newUploads)}, then 1 potentially billable
		video {extending ? "extension" : localFlash ? "edit" : "generation"}
	</p>
{:else}
	<p>
		1 potentially billable
		{extending ? "video extension" : localFlash ? "video edit" : "submission"}
	</p>
{/if}
{#if reviewed.frames.length}
	<p>
		{reviewed.frameSummary ??
			(usesMp4 ? "One clip, zero submission retries" : "One clip, zero retries")},
		{newUploads ? uploadsWord(newUploads) : "zero new uploads"}
	</p>
	<ul class={cx(style.mediaList, style.detail)} aria-label={editing ? "Source clip" : "Frames"}>
		{#each reviewed.frames as frame (frame)}
			<li>{frame}</li>
		{/each}
	</ul>
{/if}
{#if reviewed.references?.length}
	<ul
		class={cx(style.mediaList, style.detail)}
		aria-label={guidance
			? "Reference video"
			: seedanceReferences === "video"
				? reviewed.references.length === 1
					? "Video reference"
					: "Video references"
				: seedanceReferences === "image-audio"
					? "Reference images and audio"
					: isHappyWanReference(operationKey) || isToapisHappyWanReference(operationKey)
						? "Reference images and optional audio"
						: isWan26Generation(operationKey)
							? "Reference audio"
							: clips || "Reference images"}
	>
		{#each reviewed.references as reference (reference)}
			<li>{reference}</li>
		{/each}
	</ul>
{/if}
<VideoEstimate
	{listRates}
	copy={priceCopy}
	quote={reviewed.quote}
	showApproximateCredits={!!seedanceReferences}
/>
<details class={style.detail}>
	<summary>Outgoing request</summary>
	{#if newUploads && !flashBlocked}
		{@const uploadEndpoint = reviewed.uploadEndpoint ?? fileUploadRoutes[operationKey.provider]}
		<p>
			{reviewed.provisional ? "Up to " : ""}{uploadsWord(newUploads)} ·
			{`POST ${uploadEndpoint}`}
			{newUploads > 1
				? reviewed.chargeRisk || localVideo
					? " · in reference order"
					: " · starting frame first"
				: ""}
		</p>
		<p>{extending ? "Video extension" : localFlash ? "Video edit" : "Video generation"}</p>
	{/if}
	<p>{operationKey.route}</p>
	{#if reviewed.preview}
		<pre class={cx(style.json, style.wire)}>{JSON.stringify(reviewed.preview, null, 2)}</pre>
	{/if}
</details>
{#if reviewed.evidence}
	<p class={style.note}>
		<a href={reviewed.evidence.url} rel="noreferrer">
			{reviewed.evidence.title ?? "Seedance 2 API reference"} · {reviewed.evidence.date}
		</a>
	</p>
{/if}
<ul class={style.disclosure}>
	{#each reviewed.disclosures as disclosure (disclosure)}
		<li>{disclosure}</li>
	{/each}
</ul>
