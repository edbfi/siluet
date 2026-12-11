import { expect, test } from "bun:test";
import { applyInStartup } from "./startup";

test("draft commits distinguish uncertainty from an observed listener change", async () => {
	const descriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
	const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	let observed = "?overlapping-listeners";
	Object.defineProperty(navigator, "locks", {
		configurable: true,
		value: { request: async (_key: string, callback: () => unknown) => callback() },
	});
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		value: { getItem: () => observed },
	});
	try {
		const apply = async () => true;
		expect(await applyInStartup("installation", "listener", apply)).toBe(false);
		observed = "different-listener";
		expect(await applyInStartup("installation", "listener", apply)).toBeNull();
		observed = "listener";
		expect(await applyInStartup("installation", "listener", apply)).toBe(true);
	} finally {
		if (storage) Object.defineProperty(globalThis, "localStorage", storage);
		else Reflect.deleteProperty(globalThis, "localStorage");
		if (descriptor) Object.defineProperty(navigator, "locks", descriptor);
		else Reflect.deleteProperty(navigator, "locks");
	}
});
