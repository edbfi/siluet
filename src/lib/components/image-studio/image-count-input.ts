// Ark queues a cursor reset when it clamps a count on blur. If the owner
// refocuses before that frame, keep the selection made on the new value.
export function keepSelection({
	currentTarget: input,
}: FocusEvent & { currentTarget: HTMLInputElement }) {
	let restore: (() => void) | undefined;
	const refocused = () => requestAnimationFrame(() => restore?.());
	input.addEventListener("focus", refocused, { once: true });
	requestAnimationFrame(() => {
		input.removeEventListener("focus", refocused);
		if (document.activeElement !== input) return;
		const { value, selectionStart, selectionEnd, selectionDirection } = input;
		restore = () => {
			if (input.value === value && document.activeElement === input)
				input.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
		};
	});
}

// Ark parses Images in en-US and drops a typed comma, so "2,5" would read as 25 and clamp to 8. A
// typed comma is the decimal point here, so "2,5" is the fraction 2.5 that validation refuses.
export function commaAsPoint(event: InputEvent & { currentTarget: HTMLInputElement }) {
	if (!event.data?.includes(",")) return;
	event.preventDefault();
	const input = event.currentTarget;
	const start = input.selectionStart ?? input.value.length;
	const end = input.selectionEnd ?? start;
	const typed = event.data.replaceAll(",", ".");
	const next = input.value.slice(0, start) + typed + input.value.slice(end);
	if (!/^\d*(\.\d*)?$/.test(next)) return;
	input.setRangeText(typed, start, end, "end");
	input.dispatchEvent(
		new InputEvent("input", { bubbles: true, inputType: "insertText", data: typed }),
	);
}
