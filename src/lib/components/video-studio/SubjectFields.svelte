<script lang="ts">
import { tick } from "svelte";
import {
	referenceAction,
	requestControl,
	requestError,
	requestField,
	requestFieldset,
	requestLabel,
	requestLegend,
} from "#lib/components/studio/request-styles.ts";
import * as style from "#lib/components/studio/review-styles.ts";
import {
	maxSubjects,
	missingSubjects,
	type NamedSubject,
	type SubjectProblems,
} from "#lib/shared/video-studio/kling-subjects.ts";
import type { referenceHints } from "#lib/shared/video-studio/reference-hints.ts";

// A Kling 3.0 Standard pair's subjects. Each keeps its name until it is removed, and the prompt is
// never edited: a tag that lost its subject is named instead.
let {
	subjects = $bindable(),
	nextName,
	prompt,
	problems,
	hints,
	onchange,
}: {
	subjects: NamedSubject[];
	/** A name no subject of this draft has had. The page outlives these fields, so it counts. */
	nextName: () => string;
	prompt: string;
	problems: SubjectProblems;
	hints: (typeof referenceHints)["subjects"];
	onchange: () => void;
} = $props();
// A message about one action ends with the next edit, so it never stands beside a later one.
let status = $derived.by(() => {
	void [prompt, problems];
	return "";
});
const missing = $derived(missingSubjects(prompt, subjects));
/** The message for one field, if it has a problem. */
const explain = (key: string) => hints.problems[problems[key] as keyof typeof hints.problems];

// A name is never used twice, so no message repeats the last one.
async function changed(text: string, focus = "add-image") {
	onchange();
	await tick();
	status = text;
	document.getElementById(focus)?.focus();
}
function add(media: Pick<NamedSubject, "views" | "clip">) {
	const name = nextName();
	subjects.push({ name, ...media });
	void changed(`@${name} added.`, name);
}
function remove(index: number) {
	const [{ name }] = subjects.splice(index, 1);
	void changed(`@${name} removed.`, subjects[index]?.name);
}
</script>

<fieldset class={[requestFieldset, style.facts]} aria-describedby="subjects-help">
	<legend class={requestLegend}>{hints.legend}</legend>
	<p class={style.note} id="subjects-help">{hints.guide}</p>
	{#each subjects as subject, i (subject.name)}
		{@const name = subject.name}
		{@const issue = explain(name)}
		<!-- An empty new subject is told what to add. Only a wrong entry is an error. -->
		{@const wrong = !!(issue && (subject.views?.length || subject.clip))}
		{@const text = explain(`${name}-text`)}
		<label class={requestField}
			><span class={requestLabel}>@{name} {subject.views ? hints.images : hints.video}</span>
			<textarea
				id={name}
				class={requestControl}
				spellcheck="false"
				aria-describedby={`${name}-error ${name}-clip`}
				aria-invalid={wrong}
				bind:value={
					() => subject.views?.join("\n") ?? subject.clip,
					(text = "") => {
	if (subject.views) subject.views = text ? text.split("\n") : [];
	else subject.clip = text;
}
				}
			></textarea></label
		>
		<p class={wrong ? requestError : style.note} id={`${name}-error`} role="status">
			{issue}
		</p>
		<p class={style.note} id={`${name}-clip`}>{subject.views ? "" : hints.videoGuide}</p>
		<label class={requestField}
			><span class={requestLabel}>@{name} {hints.description}</span>
			<input
				class={requestControl}
				autocomplete="off"
				aria-describedby={`${name}-text-error`}
				aria-invalid={!!text}
				bind:value={subject.description}
			></label
		>
		<p class={requestError} id={`${name}-text-error`} role="status">
			{text}
		</p>
		<button type="button" class={referenceAction} onclick={() => remove(i)}>Remove @{name}</button>
	{/each}
	{#each ["image", "video"] as const as kind (kind)}
		<button
			type="button"
			id={`add-${kind}`}
			class={referenceAction}
			disabled={subjects.length >= maxSubjects}
			onclick={() => add(kind === "image" ? { views: [] } : { clip: "" })}
		>
			Add {kind} subject
		</button>
	{/each}
	<p class={style.note} role="status">{status}</p>
	<!-- A frame nobody filled in yet is no error, though it holds Review. -->
	<p
		class={problems.frames === "empty" ? style.note : requestError}
		id="frames-error"
		role="status"
	>
		{explain("frames")}
	</p>
	<p class={style.note} id="subjects-missing" role="status">
		{missing[0] && `${missing.join(", ")}: ${hints.missing}`}
	</p>
</fieldset>
