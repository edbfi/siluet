<script module lang="ts">
const paths = {
	edit: "M4 16 16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Zm10-10 3 3M12 20h9",
	search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
	filter: "M3 5h18l-7 8v5l-4 2v-7L3 5Z",
	warning: "M12 3 2 21h20L12 3Zm0 6v5m0 3v.2",
	expand: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
	compare: "M9 5H5q-2 0-2 2v10q0 2 2 2h4M15 5h4q2 0 2 2v10q0 2-2 2h-4M12 2v20",
	download: "M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4",
	again: "M20 12a8 8 0 1 1-2.4-5.7L20 8.6M20 3.6v5h-5",
	swap: "M3 8h17l-5-5m6 13H4l5 5",
	stack: "M3 3h18v7H3zM3 14h18v7H3z",
	side: "M3 5h7v14H3zM14 5h7v14h-7z",
	studio: "M3 5a2 2 0 0 1 2-2h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2ZM9 3v18",
	gallery: "M5 3h4v7H3V5q0-2 2-2ZM14 3h5q2 0 2 2v5h-7ZM3 14h6v7H5q-2 0-2-2zM14 14h7v5q0 2-2 2h-5z",
	jobs: "M3 12a9 9 0 1 0 2.5-6.2L3 8m0-5v5h5m4-1v5l3 2",
	settings: "M3 6h4m4 0h10M3 18h10m4 0h4M3 12h12m4 0h2M7 4h4v4H7zm8 6h4v4h-4zm-2 6h4v4h-4z",
	minus: "M4 12h16",
	send: "m3 4 18 8-18 8 3-8Zm3 8h15",
	model: "m12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5",
	wand: "m3 18 12-12 3 3-12 12Zm8-8 3 3M5 3v5M2.5 5.5h5M19 14v6m-3-3h6M20 2v3m-1.5-1.5h3",
	add: "M12 5v14M5 12h14",
	back: "m14 6-6 6 6 6",
	forward: "m10 6 6 6-6 6",
	open: "m6 9 6 6 6-6",
	check: "m5 12.5 4.5 4.5L19 7.5",
	remove: "m6 6 12 12M18 6 6 18",
	image:
		"M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM4 17l5-4 3 2 4-4 5 5",
	video:
		"M4 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM16 9l6-3v12l-6-3z",
	audio: "M9 18V6l11-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
	file: "M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v5h5",
	play: "M8 5.5v13l11-6.5z",
	link: "M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5",
};
export type IconName = keyof typeof paths;
</script>

<script lang="ts">
import { css } from "#styled-system/css";

let { name }: { name: IconName } = $props();
</script>

<svg
	class={css({
		width: "1.25rem",
		height: "1.25rem",
		flex: "none",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.65,
		strokeLinecap: "round",
		strokeLinejoin: "round",
	})}
	viewBox="0 0 24 24"
	aria-hidden="true"
>
	<path d={paths[name]} />
</svg>
