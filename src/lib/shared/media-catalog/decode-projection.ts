/** Expand a packed production projection before the catalog readers run. */
export function decodeProjection(encoded: string) {
	const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
	const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
	return new Response(decoded).json();
}
