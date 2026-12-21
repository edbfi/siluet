<script lang="ts">
import {
	badge,
	caption,
	card,
	grid,
	link,
	page,
	preview,
	tile,
} from "#lib/components/gallery/gallery-styles.ts";
import PrivateDownload from "#lib/components/gallery/PrivateDownload.svelte";
import SavedImageDetails from "#lib/components/gallery/SavedImageDetails.svelte";
import VideoTile from "#lib/components/gallery/VideoTile.svelte";
import { privateSource, readCap } from "#lib/components/media/private-media.ts";
import { mediaFileName } from "#lib/shared/gallery/file-name.ts";
import { setBadge, setWords } from "#lib/shared/gallery/image-set.ts";
import { layerCountText } from "#lib/shared/gallery/positioned-layers.ts";
import { shortJobId } from "#lib/shared/jobs/short-id.ts";
import { css } from "#styled-system/css";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
const unavailable = $state<Record<string, string>>({});
const deferred = $state<Record<string, boolean>>({});
const cell = css({ gridArea: "1 / 1" });
</script>

<svelte:head><title>Gallery · Siluet</title></svelte:head>
<!-- The tab's read cap, which browser journeys read from the built page (D5). -->
<section class={page} aria-labelledby="gallery-title" data-read-cap={readCap}>
	<h1 id="gallery-title">Gallery</h1>
	{#if data.pending}
		<p role="status">Removal of both files is pending.</p>
	{/if}
	{#if data.images.length}
		<ul class={grid} aria-label="Saved media">
			{#each data.images as image (image.jobId)}
				{@const href = `/gallery/${encodeURIComponent(image.jobId)}`}
				{@const source =
					"positions" in image
						? image.frameRevision && `${href}/thumbnail/2/${image.frameRevision}`
						: image.available && `${href}/thumbnail`}
				<li class={tile}>
					<a class={card} {href}>
						<div class={preview}>
							{#if "positions" in image
								? image.positions.includes(1)
								: image.available && image.mime === "video/mp4"}
								<VideoTile
									{href}
									poster={"positions" in image
										? image.posterRevision && `${href}/poster/1/${image.posterRevision}`
										: image.poster}
								/>
							{:else if source && !unavailable[source]}
								<img
									class={cell}
									alt=""
									decoding="async"
									{@attach privateSource(source, "image/webp", "thumbnail", {
										failed: (missing) =>
											(unavailable[source] = missing ? "File unavailable" : "Preview unavailable"),
										deferred: (value) => (deferred[source] = value),
									})}
								>
								{#if deferred[source]}
									<span class={cell}>Focus or hover to preview</span>
								{/if}
							{:else}
								<span>{source ? unavailable[source] : "File unavailable"}</span>
							{/if}
						</div>
						<div class={caption}>
							{#if "positions" in image}
								<strong>
									{image.positions.length === 2
										? "Video and last frame"
										: image.positions[0] === 1
											? "Video"
											: "Last frame"}
									{shortJobId(image.jobId)}
								</strong>
							{:else}
								<strong
									>{image.layerCount !== undefined
										? "Image decomposition"
										: image.members
											? setWords(image.series).title
											: image.mime === "video/mp4"
												? "Video"
												: "Image"}
									{shortJobId(image.jobId)}</strong
								>
								{#if image.layerCount !== undefined}
									<span class={badge}>{layerCountText(image.layerCount)}</span>
								{:else if image.set}
									<span class={badge}>{setBadge(image.set)}</span>
								{/if}
								<SavedImageDetails {...image} />
							{/if}
						</div>
					</a>
					{#if "available" in image &&
						image.available &&
						!image.members &&
						image.layerCount === undefined}
						{@const kind = image.mime === "video/mp4" ? "video" : "image"}
						<!-- A sibling of the card link: a download of the authenticated original file. -->
						<PrivateDownload
							src={`${href}/media`}
							mime={image.mime}
							{kind}
							size={kind === "image" ? image.size : undefined}
							name={mediaFileName(image.jobId, image.mime)}
							label={`Download ${image.codec ? "original" : kind} ${shortJobId(image.jobId)}`}
						/>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p>No saved media yet. Completed jobs appear here automatically.</p>
		<a class={link} href="/jobs">Open Jobs</a>
	{/if}
</section>
