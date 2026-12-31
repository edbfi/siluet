/**
 * How much time has passed by the wall clock, which goes on while the computer sleeps. A clock that is set
 * back only hides the time since the last look at it, so look often.
 */
export function createStopwatch(now: () => number) {
	let seen = now();
	let passed = 0;
	return {
		/** Begin again, or with time that has passed already. */
		restart(from = 0) {
			seen = now();
			passed = from;
		},
		read() {
			const at = now();
			passed += Math.max(0, at - seen);
			seen = at;
			return passed;
		},
	};
}
