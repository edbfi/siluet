export const pairPosterFilename = /^pair-poster-([a-f0-9]{32})(\.part)?$/;

export function pairPosterName(revision: string) {
	if (!/^[a-f0-9]{32}$/.test(revision)) throw Error("Invalid pair poster revision.");
	return `pair-poster-${revision}`;
}
