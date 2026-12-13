<script lang="ts">
import type { SavedVideoFormat } from "#lib/shared/gallery/video-format.ts";
import { meta } from "./gallery-styles";

let {
	mime,
	width,
	height,
	savedAt,
	duration,
	codec,
	colour,
}: {
	mime: string;
	width: number;
	height: number;
	savedAt: number;
	duration?: number | null;
	codec?: SavedVideoFormat["codec"];
	colour?: SavedVideoFormat["colour"];
} = $props();
const format = new Intl.DateTimeFormat("en", {
	timeZone: "UTC",
	dateStyle: "medium",
	timeStyle: "short",
});
</script>
<p class={meta}>
	{mime === "video/mp4"
		? `MP4 · ${duration?.toFixed(2)} seconds`
		: mime === "image/png"
			? "PNG"
			: mime === "image/webp"
				? "WebP"
				: "JPEG"}
	{codec === "hevc-main10" && colour
		? `· HEVC Main 10 · ${colour === "bt709" ? "BT.709 SDR" : "BT.2100 HLG"}`
		: ""}
	· {width} × {height}<br>
	<time datetime={new Date(savedAt).toISOString()}>Saved {format.format(savedAt)} UTC</time>
</p>
