// Only the stamped archive imports this module. Bind in the startup hook,
// then recheck the same transport whenever Review or claim needs the trial.
const key = Symbol.for("siluet.fixture.seedance");
let bound: { record: object; fetch: typeof fetch } | undefined;

function immutable(target: object, key: PropertyKey): unknown {
	const field = Object.getOwnPropertyDescriptor(target, key);
	return field && "value" in field && !field.configurable && !field.writable
		? field.value
		: undefined;
}

function current(installed: unknown) {
	return (
		["127.0.0.1", "::1"].includes(process.env.SILUET_SERVER_HOST ?? "") &&
		Object.getOwnPropertyDescriptor(globalThis, "fetch")?.value === installed &&
		Object.getOwnPropertyDescriptor(globalThis, Symbol.for("siluet.fixture.fetch"))?.value ===
			installed
	);
}

export function bindSeedancePreload(stamp: string) {
	const record = immutable(globalThis, key);
	if (
		bound ||
		!record ||
		typeof record !== "object" ||
		Object.getPrototypeOf(record) !== null ||
		!Object.isFrozen(record) ||
		immutable(record, "stamp") !== stamp
	)
		return false;
	const installed = immutable(record, "fetch");
	if (typeof installed !== "function" || !current(installed)) return false;
	bound = { record, fetch: installed as typeof fetch };
	return true;
}

export function seedancePreloadReady() {
	return !!bound && immutable(globalThis, key) === bound.record && current(bound.fetch);
}

export function fetchSeedanceFixture(url: string, init: BunFetchRequestInit, onSend?: () => void) {
	if (!bound || !seedancePreloadReady()) throw new Error("Missing Seedance fixture preload.");
	onSend?.();
	return bound.fetch(url, init);
}
