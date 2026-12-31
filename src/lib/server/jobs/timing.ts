export const second = 1000;
export const minute = 60 * second;
export const hour = 60 * minute;

export const clamp = (value: number, low: number, high: number) =>
	Math.min(high, Math.max(low, value));
/** The older a task is, the less often it is looked at: every 2 seconds at first, then every 30. */
export const checkGap = (age: number) => clamp(age / 10, 2 * second, 30 * second);
export const backoff = (attempts: number, longest: number) =>
	Math.min(longest, 2 * second * 2 ** Math.min(attempts, 20));

/** How long jobs go on after the owner has left. */
export const finishMs = hour;
/** Before that time is over, no submission starts any more. This is longer than one can take. */
export const lastSubmitMs = 3 * minute;
