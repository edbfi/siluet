import type { QueueKey } from "../media-catalog/queue-row";

export const recraftRasterModels: readonly string[] = [
	"recraft-v4.1",
	"recraft-v4.1-flash",
	"recraft-v4.1-pro",
];

/** A claimed click must still normalize the same way after a catalog change. */
export function isRecraftRaster(key: QueueKey) {
	return (
		key.provider === "poyo" &&
		key.operation === "text-to-image" &&
		recraftRasterModels.includes(key.model)
	);
}

export const colorPreference =
	"Colors are preferences. Poyo.ai does not guarantee a match or priority.";

/** The saved draft and the signed request share one spelling of each choice. */
export function parseColor(wire: string, value: unknown) {
	if (typeof value !== "string") return { error: "Enter a color as #RRGGBB." };
	if (!value.trim()) return {};
	const max = wire === "colors" ? 10 : 1;
	const parts = value.split(",", max + 1);
	for (const [index, entry] of parts.entries()) {
		const color = entry.trim();
		if (index >= max) return { error: `Color ${index + 1} exceeds the limit of ${max}.` };
		if (!/^#[a-fA-F0-9]{6}$/.test(color)) return { error: `Enter color ${index + 1} as #RRGGBB.` };
		parts[index] = color.toLowerCase();
	}
	return { value: parts.join(",") };
}

/** Normalize a copy for claim and batch identity, independent of which control was edited last. */
export function normalizeColorOptions(options: Record<string, unknown>) {
	for (const wire of ["colors", "background_color"]) {
		if (!Object.hasOwn(options, wire)) continue;
		const parsed = parseColor(wire, options[wire]);
		if (parsed.error) return false;
		delete options[wire];
		if (parsed.value) options[wire] = parsed.value;
	}
	return true;
}

/** Only validated canonical strings reach the request builder. */
export function colorInput(wire: string, value: string) {
	if (parseColor(wire, value).value !== value)
		throw new Error("Expected a validated Recraft color.");
	const colors = value.split(",").map((hex) => {
		const n = Number.parseInt(hex.slice(1), 16);
		return { r: n >> 16, g: (n >> 8) & 255, b: n & 255 };
	});
	return wire === "colors" ? colors : colors[0];
}
