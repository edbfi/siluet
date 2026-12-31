/**
 * The time for whatever is kept in memory. It follows the wall clock, also through a sleep, but never
 * goes back: a wall clock that is set back only hides the time since the last look, so look often.
 */
export function createClock(now: () => number) {
	let seen = now();
	let time = seen;
	return () => {
		const at = now();
		time += Math.max(0, at - seen);
		seen = at;
		return time;
	};
}
