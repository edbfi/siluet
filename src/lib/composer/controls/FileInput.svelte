<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import { kindList, kindOfFile, type MediaKind } from "#lib/core/form/media.ts";
import { addAction, caution } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";

let {
	label,
	accepts,
	room,
	replaces = false,
	onfiles,
}: {
	label: string;
	accepts: MediaKind[];
	/** How many more files fit. A full field still says why it takes no more. */
	room: number;
	replaces?: boolean;
	onfiles: (files: { file: File; kind: MediaKind }[]) => void;
} = $props();

let refused = $state("");

/** Also used by the field around this input for files that are dropped or pasted there. */
export function take(files: File[]) {
	const fitting = files.flatMap((file) => {
		const kind = kindOfFile(file);
		return kind && accepts.includes(kind) ? [{ file, kind }] : [];
	});
	const taken = fitting.slice(0, room);
	const reasons = [
		fitting.length < files.length && `This field takes ${accepts.join(" or ")} files.`,
		taken.length < fitting.length && `It has room for ${taken.length}.`,
	].filter(Boolean);
	refused = reasons.length
		? `${files.length - taken.length} of ${files.length} not added. ${reasons.join(" ")}`
		: "";
	if (taken.length) onfiles(taken);
}
</script>

{#if room > 0}
	<label class={addAction}>
		<Icon name={accepts.length === 1 && accepts[0] ? accepts[0] : "add"} />
		{replaces ? "Replace" : "Add"}
		{kindList(accepts)}
		<input
			class={css({
				position: "absolute",
				inset: 0,
				width: "100%",
				height: "100%",
				padding: 0,
				opacity: 0,
				cursor: "pointer",
			})}
			type="file"
			accept={accepts.map((kind) => `${kind}/*`).join(",")}
			multiple={room > 1}
			aria-label={`${replaces ? "Replace" : "Add"} ${kindList(accepts)} for ${label}`}
			onchange={({ currentTarget }) => {
				const files = [...(currentTarget.files ?? [])];
				currentTarget.value = "";
				take(files);
			}}
		>
	</label>
{/if}
{#if refused}
	<p class={caution} role="status">{refused}</p>
{/if}
