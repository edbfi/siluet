export const positiveInteger = (n: unknown): n is number =>
	typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export const positiveDuration = (n: unknown): n is number =>
	typeof n === "number" && Number.isFinite(n) && n > 0;
