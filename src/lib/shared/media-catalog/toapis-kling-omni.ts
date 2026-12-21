type Key =
	Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined;
export const klingOmniReferenceLimit = 7;

function isOmni(key: Key) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.model === "kling-v3-omni"
	);
}

export function isKlingOmniFrame(key: Key) {
	return (
		isOmni(key) &&
		(key?.operation === "first-frame-to-video" ||
			key?.operation === "first-and-last-frame-to-video")
	);
}

export function isKlingOmniReference(key: Key) {
	return isOmni(key) && key?.operation === "image-reference-to-video";
}

export function isKlingOmniMedia(key: Key) {
	return isKlingOmniFrame(key) || isKlingOmniReference(key);
}

// ToAPIs normalizes these aliases. Validate first mentions without rewriting the prompt.
export function omniMarkerProblem(prompt: string, slots: number, frames: boolean) {
	// Split out exact markers first so brackets around prose can enclose a marker too.
	const parts = prompt.split(
		/(<<<image_[1-9]\d*>>>|\{\{image_[1-9]\d*\}\}|\[\[image_[1-9]\d*\]\]|\$\{image_[1-9]\d*\})/,
	);
	const malformed = "Check the marker spelling. Only image markers are allowed.";
	let seen = 0;
	const brackets: boolean[] = [];
	for (const [index, part] of parts.entries()) {
		if (index % 2 === 0) {
			// Explicit marker openings reserve asset names. In prose, only flag numeric references.
			if (
				/(?:<<<|\{\{|\[\[|\$\{)\s*(?:image|video|element)_/i.test(part) ||
				/[<{$]\s*(?:image|video|element)_\d|\b(?:image|video|element)_\d+\s*(?:[>}]|\]\])/i.test(
					part,
				)
			)
				return malformed;
			const next = parts[index + 1];
			if (
				(index && /^[>}]/.test(part)) ||
				(next?.startsWith("<") && part.endsWith("<")) ||
				(next?.startsWith("{") && /[{$]$/.test(part))
			)
				return malformed;
			// Only unmatched square brackets touching a marker are errors.
			for (let i = 0; i < part.length; i++) {
				if (part[i] === "[") brackets.push(i === part.length - 1 && index < parts.length - 1);
				if (part[i] === "]" && brackets.pop() === undefined && index && i === 0) return malformed;
			}
			continue;
		}
		const position = Number(part.match(/image_(\d+)/)?.[1]);
		if (frames && slots === 1 && position === 2)
			return "Remove the ending marker or add an ending frame.";
		if (!Number.isSafeInteger(position)) return malformed;
		if (position > slots)
			return frames ? `No frame matches image_${position}.` : `No image matches image_${position}.`;
		if (position > seen + 1)
			return frames ? "Mention the starting frame first." : `Mention image_${seen + 1} first.`;
		seen = Math.max(seen, position);
	}
	if (brackets.includes(true)) return malformed;
	if (seen === slots) return null;
	if (!frames) return `Insert the marker for image_${seen + 1}.`;
	return seen
		? "Insert the ending frame marker after the starting frame."
		: "Insert the starting frame marker.";
}
