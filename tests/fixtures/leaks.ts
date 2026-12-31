import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Short pieces from all over a file. One whose bytes are nearly all alike would be found anywhere. */
function piecesOf(bytes: Uint8Array) {
	const pieces: Uint8Array[] = [];
	for (let at = 0; at + 16 <= bytes.length; at += Math.max(16, Math.floor(bytes.length / 500))) {
		const piece = bytes.subarray(at, at + 16);
		if (new Set(piece).size > 8) pieces.push(piece);
	}
	return pieces;
}

/** Where any piece of these files or texts can be read on the disk, below a directory. */
export async function leaksIn(directory: string, secrets: Record<string, Uint8Array | string>) {
	const wanted = Object.entries(secrets).map(([name, secret]) => {
		const pieces = typeof secret === "string" ? [Buffer.from(secret)] : piecesOf(secret);
		if (!pieces.length) throw new Error(`Nothing to look for in ${name}.`);
		return { name, pieces };
	});
	const found: string[] = [];
	const entries = await readdir(directory, { recursive: true, withFileTypes: true });
	for (const entry of entries.filter((entry) => entry.isFile())) {
		const path = join(entry.parentPath, entry.name);
		const bytes = await readFile(path);
		for (const { name, pieces } of wanted)
			if (pieces.some((piece) => bytes.includes(piece))) found.push(`${name} in ${path}`);
	}
	return found;
}
