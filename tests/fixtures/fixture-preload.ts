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

// Each stamped archive binds once at startup and checks the same transport at handoff.
export function fixturePreload(key: symbol, name: string) {
	let bound: { record: object; fetch: typeof fetch } | undefined;
	function bind(stamp: string) {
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

	function ready() {
		return !!bound && immutable(globalThis, key) === bound.record && current(bound.fetch);
	}

	function send(url: string | URL, init: BunFetchRequestInit, onSend?: () => void) {
		if (!bound || !ready()) throw new Error(`Missing ${name} fixture preload.`);
		onSend?.();
		return bound.fetch(url, init);
	}
	return { bind, ready, send };
}
