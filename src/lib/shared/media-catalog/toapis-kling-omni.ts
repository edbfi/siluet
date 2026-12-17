export function isKlingOmniFrame(
	key: Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined,
) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.model === "kling-v3-omni" &&
		(key.operation === "first-frame-to-video" || key.operation === "first-and-last-frame-to-video")
	);
}

// ToAPIs normalizes these aliases. Validate first mentions without rewriting the prompt.
export function omniMarkerProblem(prompt: string, paired: boolean) {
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
		const marker = part.match(/image_\d+/)?.[0];
		if (marker !== "image_1" && marker !== "image_2") return `No frame matches ${marker}.`;
		if (marker === "image_2") {
			if (!paired) return "Remove the ending marker or add an ending frame.";
			if (!seen) return "Mention the starting frame first.";
			seen = 2;
		} else if (!seen) seen = 1;
	}
	if (brackets.includes(true)) return malformed;
	if (!seen) return "Insert the starting frame marker.";
	if (paired && seen < 2) return "Insert the ending frame marker after the starting frame.";
	return null;
}
