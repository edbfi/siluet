const full = /(?:^|: )database or disk is full$/u;
/** Drizzle wraps the driver error as its `cause`; test each message in the chain. */
export function driverMessage(error: unknown, pattern: RegExp) {
	for (let at = error, depth = 0; at instanceof Error && depth < 4; at = at.cause, depth++)
		if (pattern.test(at.message)) return true;
	return false;
}
export const databaseFull = (error: unknown) => driverMessage(error, full);
