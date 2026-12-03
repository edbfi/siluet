// A RatioFollower over reactive test state, inside an effect root, for ratio-follower.test.ts.
// Bun resolves `svelte` to its server build, whose flushSync does nothing, so effects run on the
// next task instead.
import type { RatioInput, RatioSource, Shape } from "#lib/shared/media-catalog/ratio-match.ts";
import { RatioFollower, type RatioTarget } from "./ratio-follower.svelte.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

export async function followed(options: {
	preselect: Json | undefined;
	target: (shape: Shape) => RatioTarget | null;
	follows?: (value: Json | undefined) => boolean;
	input?: RatioInput;
	source?: RatioSource;
}) {
	const state = $state<{
		input: RatioInput | undefined;
		source: RatioSource;
		value: Json | undefined;
		status: string;
	}>({
		input: options.input ?? { kind: "empty" },
		source: options.source ?? "default",
		value: options.preselect,
		status: "",
	});
	let follower: RatioFollower | undefined;
	const cleanup = $effect.root(() => {
		follower = new RatioFollower({
			role: "reference 1",
			label: () => "size",
			input: () => state.input,
			source: () => state.source,
			setSource: (source) => {
				state.source = source;
			},
			value: () => state.value,
			set: (value) => {
				state.value = value;
			},
			target: options.target,
			follows: options.follows ?? (() => false),
			revert: () => {
				state.value = options.preselect;
			},
			announce: (text) => {
				state.status = text;
			},
		});
	});
	await settle();
	return {
		state,
		follower: follower as RatioFollower,
		/** Sets the input and runs the follower's effect. */
		async input(input: RatioInput) {
			state.input = input;
			await settle();
		},
		cleanup,
	};
}
