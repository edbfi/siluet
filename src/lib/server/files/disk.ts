import { statfsSync } from "node:fs";

/** Siluet never fills the disk past this. */
export const freeSpaceFloor = 512 * 1024 * 1024;

export class DiskFull extends Error {
	constructor() {
		super("There is not enough free disk space. Siluet keeps 512 MB free.");
	}
}

function freeBytes(directory: string) {
	const { bavail, bsize } = statfsSync(directory);
	return bavail * bsize;
}

/** Shares the free space between files that are written at the same time. */
export function createDisk(directory: string, readFree = freeBytes) {
	let pending = 0;
	return {
		/**
		 * Set `bytes` aside before writing them. Report each write, and release when the file is closed.
		 * `written` returns how many bytes were more than what was set aside.
		 */
		reserve(bytes: number) {
			if (readFree(directory) - pending - bytes < freeSpaceFloor) throw new DiskFull();
			pending += bytes;
			let left = bytes;
			const written = (count: number) => {
				// The disk itself now counts these.
				const used = Math.min(count, left);
				left -= used;
				pending -= used;
				return count - used;
			};
			const release = () => void written(left);
			return { written, release, [Symbol.dispose]: release };
		},
	};
}
export type Disk = ReturnType<typeof createDisk>;
