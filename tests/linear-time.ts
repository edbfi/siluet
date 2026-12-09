/**
 * The fastest of a few runs, in milliseconds. A linear-time check compares this with a bound a
 * quadratic scan would exceed many times over, so one garbage collection or busy core during a
 * single run cannot fail it.
 */
export function fastestRun(run: () => void, runs = 3): number {
	let fastest = Number.POSITIVE_INFINITY;
	for (let attempt = 0; attempt < runs; attempt++) {
		const start = performance.now();
		run();
		fastest = Math.min(fastest, performance.now() - start);
	}
	return fastest;
}
