export const MiB = 1024 * 1024;
export const calibrationBytes = 64 * MiB;

/** Peak resident set size so far, in the runtime's own unit. */
export const peak = () => process.resourceUsage().maxRSS;

/**
 * Fill a 64 MiB buffer so every page is resident, and read the unit `maxRSS` reports in from
 * how far the peak moved: kibibytes, as documented, or bytes.
 */
export function calibrateGalleryRss() {
	const before = peak();
	const buffer = new Uint8Array(calibrationBytes);
	for (let offset = 0; offset < buffer.length; offset += 4096) buffer[offset] = 1;
	const after = peak();
	const unit = after - before > calibrationBytes / 2 ? 1 : 1024;
	return { before: before * unit, after: after * unit, unit, touched: buffer.length };
}

export const timed = async <T>(
	stages: Record<string, number>,
	name: string,
	work: () => Promise<T>,
) => {
	const start = performance.now();
	try {
		return await work();
	} finally {
		stages[name] = Math.round(performance.now() - start);
	}
};

/** Peak counts of the stages that ran together. */
export type Concurrency = Record<string, number | boolean>;
export const counter = (concurrency: Concurrency, name: string) => {
	let running = 0;
	concurrency[name] = 0;
	return {
		get running() {
			return running;
		},
		/** Count one more running; the returned function, once, counts it finished. */
		enter() {
			concurrency[name] = Math.max(Number(concurrency[name]), ++running);
			let left = false;
			return () => {
				if (left) return;
				left = true;
				running--;
			};
		},
		async around<T>(work: () => Promise<T>) {
			const leave = this.enter();
			try {
				return await work();
			} finally {
				leave();
			}
		},
	};
};
