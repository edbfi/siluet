// The guide order is also the wire order. Only the two child choices are draft fields.
export const geminiSafety = [
	["HATE_SPEECH", "Hate speech"],
	["DANGEROUS_CONTENT", "Dangerous content"],
	["SEXUALLY_EXPLICIT", "Sexually explicit"],
	["HARASSMENT", "Harassment"],
	["CIVIC_INTEGRITY", "Civic integrity"],
].map(([name, label]) => {
	const category = `HARM_CATEGORY_${name}`;
	const prefix = `metadata.safetySettings.${category}.`;
	return { category, label, threshold: `${prefix}threshold`, method: `${prefix}method` };
});

export const geminiThresholds = [
	"OFF",
	"BLOCK_NONE",
	"BLOCK_LOW_AND_ABOVE",
	"BLOCK_MEDIUM_AND_ABOVE",
	"BLOCK_ONLY_HIGH",
] as const;
export const geminiMethods = ["SEVERITY", "PROBABILITY"] as const;
