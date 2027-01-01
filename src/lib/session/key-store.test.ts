import { expect, spyOn, test } from "bun:test";
import { toBase64Url } from "../core/key-message";
import {
	type BrowserKey,
	browserName,
	commitKey,
	createCandidate,
	KeyUnavailable,
	readKey,
} from "./key-store";

// The key error names the browser by its most specific product token, not the last one.
test("the key error names the browser the owner is using", () => {
	const agents = {
		"Chrome/159.0.0.0":
			"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
		"Edg/159.0.0.0":
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
		"Firefox/159.0": "Mozilla/5.0 (X11; Linux x86_64; rv:159.0) Gecko/20100101 Firefox/159.0",
		"Safari/27.2":
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15",
	};
	for (const [name, agent] of Object.entries(agents)) expect(browserName(agent)).toBe(name);
});

/**
 * A small IndexedDB with the one store the key uses. Requests answer on later tasks; a
 * transaction applies its writes and completes once its requests and their handlers ran.
 */
function fakeIndexedDB() {
	const data = new Map<string, unknown>();
	const events: string[] = [];
	const control = { refusedKey: "", failPut: false, failOpen: false, failGet: false };
	const later = (step: () => void) => setTimeout(step, 0);
	const db = {
		close() {},
		transaction(_store: string, _mode: string) {
			const writes = new Map<string, unknown>();
			let open = 0;
			let failed = false;
			let done = false;
			const transaction: Record<string, unknown> & {
				oncomplete?: () => void;
				onerror?: () => void;
				onabort?: () => void;
			} = { error: null };
			const settle = () =>
				later(() => {
					if (open || done) return;
					done = true;
					if (failed) {
						transaction.onerror?.();
						transaction.onabort?.();
						return;
					}
					for (const [key, value] of writes)
						if (value === undefined) data.delete(key);
						else data.set(key, value);
					events.push("complete");
					transaction.oncomplete?.();
				});
			const request = (run: () => unknown, fail = false) => {
				const req: {
					result?: unknown;
					error?: unknown;
					onsuccess?: () => void;
					onerror?: (event: Partial<Event>) => void;
				} = {};
				open++;
				later(() => {
					open--;
					const result = fail ? new DOMException("Quota exceeded.", "QuotaExceededError") : run();
					if (result instanceof DOMException) {
						failed = true;
						transaction.error = req.error = result;
						req.onerror?.({
							preventDefault() {
								failed = false;
							},
							stopPropagation() {},
						});
					} else {
						req.result = result;
						req.onsuccess?.();
					}
					settle();
				});
				return req;
			};
			transaction.objectStore = () => ({
				get: (key: string) =>
					request(() => (writes.has(key) ? writes.get(key) : data.get(key)), control.failGet),
				put: (value: unknown, key: string) => {
					const { key: stored } = value as BrowserKey;
					if (stored.algorithm.name === control.refusedKey)
						throw new DOMException("Not cloned.", "DataCloneError");
					events.push("put");
					return request(() => writes.set(key, value), control.failPut);
				},
				delete: (key: string) => request(() => writes.set(key, undefined)),
			});
			return transaction;
		},
	};
	const indexedDB = {
		open() {
			const req: {
				result?: unknown;
				onsuccess?: () => void;
				onerror?: () => void;
				onupgradeneeded?: () => void;
			} = {};
			later(() => {
				if (control.failOpen) return req.onerror?.();
				req.result = db;
				req.onsuccess?.();
			});
			return req;
		},
	};
	return { indexedDB, data, events, control };
}

const installation = "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f";
Object.assign(globalThis, {
	location: { origin: "http://127.0.0.1:4000" },
	isSecureContext: true,
});
async function key(signs = true, namedCurve = "P-256"): Promise<BrowserKey> {
	const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve }, false, [
		"sign",
		"verify",
	]);
	const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
	// A public key cannot sign, as a record restored without its private key.
	return { key: signs ? pair.privateKey : pair.publicKey, spki };
}
function install() {
	const fake = fakeIndexedDB();
	Object.assign(globalThis, { indexedDB: fake.indexedDB });
	return fake;
}

test("a read tells no key, one that cannot sign here and a usable one apart", async () => {
	const fake = install();
	expect(await readKey(installation)).toBeNull();
	const [unusable, usable] = [await key(false), await key()];
	fake.data.set(installation, unusable);
	expect(await readKey(installation)).toEqual({ key: null, spki: unusable.spki });
	fake.data.set(installation, usable);
	expect(await readKey(installation)).toBe(usable);
	// Browsers read a key that they do not know as null, or fail to clone it. A new one takes its place.
	for (const lost of [null, new DOMException("Not cloned.", "DataCloneError")]) {
		fake.data.set(installation, lost);
		expect(await readKey(installation)).toEqual({ key: null, spki: null });
		expect(await commitKey(installation, usable, null)).toBe(true);
		expect(fake.data.get(installation)).toBe(usable);
	}
});

test("a stored P-384 key keeps its SPKI but is never used to sign", async () => {
	const fake = install();
	const stored = await key(true, "P-384");
	fake.data.set(installation, stored);
	using signing = spyOn(crypto.subtle, "sign");
	expect(await readKey(installation)).toEqual({ key: null, spki: stored.spki });
	expect(signing).not.toHaveBeenCalled();
});

test("one failure to sign passes, and a lasting one or a wrong length makes the key unusable", async () => {
	const fake = install();
	const stored = await key();
	fake.data.set(installation, stored);
	const unusable = { key: null, spki: stored.spki };
	const failing = (name: string) => async () => {
		throw new DOMException("Failed.", name);
	};
	using signing = spyOn(crypto.subtle, "sign");
	signing.mockImplementationOnce(failing("OperationError"));
	expect(await readKey(installation)).toBe(stored);
	signing.mockImplementationOnce(failing("NotSupportedError"));
	expect(await readKey(installation)).toEqual(unusable);
	for (const always of [failing("OperationError"), async () => new ArrayBuffer(63)]) {
		signing.mockImplementation(always);
		expect(await readKey(installation)).toEqual({ ...unusable, guess: true });
	}
});

test("a failed read is not a missing key, and the next read works", async () => {
	const fake = install();
	expect(await readKey(installation)).toBeNull();
	const stored = await key();
	fake.data.set(installation, stored);
	for (const failure of ["failOpen", "failGet"] as const) {
		fake.control[failure] = true;
		expect(await readKey(installation)).toBe("unreadable");
		fake.control[failure] = false;
		expect(await readKey(installation)).toBe(stored);
	}
	// Some browsers throw at once where site data is blocked. One without IndexedDB has no key.
	const blocked = () => {
		throw new DOMException("Denied.", "SecurityError");
	};
	Object.assign(globalThis, { indexedDB: { open: blocked } });
	expect(await readKey(installation)).toBe("unreadable");
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, get: blocked });
	expect(await readKey(installation)).toBe("unreadable");
	await expect(createCandidate(installation)).rejects.toBeInstanceOf(KeyUnavailable);
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true });
	expect(await readKey(installation)).toBeNull();
	await expect(createCandidate(installation)).rejects.toBeInstanceOf(KeyUnavailable);
});

test("a candidate is checked and held in memory only", async () => {
	const fake = install();
	const candidate = await createCandidate(installation);
	expect(candidate.key.type).toBe("private");
	expect(candidate.key.extractable).toBe(false);
	expect(fake.data.size).toBe(0);
	Object.assign(globalThis, { isSecureContext: false });
	await expect(createCandidate(installation)).rejects.toThrow("cannot keep a sign-in key");
	Object.assign(globalThis, { isSecureContext: true });
});

test("a candidate is ML-DSA-87 only where the browser can make, store and sign with one", async () => {
	const fake = install();
	const made = async () => (await createCandidate(installation)).key.algorithm.name;
	expect(await made()).toBe("ML-DSA-87");
	fake.control.refusedKey = "ML-DSA-87";
	expect(await made()).toBe("ECDSA");
	fake.control.refusedKey = "";
	const { subtle } = crypto;
	for (const step of ["generateKey", "sign"] as const) {
		const real = subtle[step].bind(subtle) as (...given: unknown[]) => Promise<never>;
		using _ = spyOn(subtle, step).mockImplementation((async (...given: unknown[]) => {
			if ((given[0] as Algorithm).name === "ML-DSA-87")
				throw new DOMException("Unrecognized name.", "NotSupportedError");
			return real(...given);
		}) as never);
		expect(await made()).toBe("ECDSA");
	}
	const sign = subtle.sign.bind(subtle);
	using _ = spyOn(subtle, "sign").mockImplementation((async (...given: Parameters<typeof sign>) =>
		(await sign(...given)).slice(0, 64)) as never);
	expect(await made()).toBe("ECDSA");
	expect(fake.data.size).toBe(0);
});

test("storage that fails gives no weaker key", async () => {
	for (const failure of ["failPut", "failGet", "failOpen"] as const) {
		const fake = install();
		const made = spyOn(crypto.subtle, "generateKey");
		fake.control[failure] = true;
		await expect(createCandidate(installation)).rejects.toBeInstanceOf(KeyUnavailable);
		expect(made).toHaveBeenCalledTimes(1);
		made.mockRestore();
	}
});

test("the commit puts the candidate only while the stored SPKI is the expected one", async () => {
	const fake = install();
	// An absent record.
	const first = await key();
	expect(await commitKey(installation, first, null)).toBe(true);
	expect(fake.data.get(installation)).toBe(first);
	// The base it read.
	const second = await key();
	expect(await commitKey(installation, second, first.spki)).toBe(true);
	expect(fake.data.get(installation)).toBe(second);
	// An unchanged record that cannot sign is overwritten.
	const unusable = await key(false);
	fake.data.set(installation, unusable);
	const third = await key();
	expect(await commitKey(installation, third, unusable.spki)).toBe(true);
	expect(fake.data.get(installation)).toBe(third);
	// Another tab replaced it: refused, and the stored record stays.
	const late = await key();
	expect(await commitKey(installation, late, second.spki)).toBe(false);
	expect(fake.data.get(installation)).toBe(third);
	expect(await commitKey(installation, late, null)).toBe(false);
	expect(fake.data.get(installation)).toBe(third);
});

test("the commit settles only once its transaction completes, and a failing put rejects", async () => {
	const fake = install();
	const candidate = await key();
	await commitKey(installation, candidate, null).then(() => fake.events.push("settled"));
	expect(fake.events).toEqual(["put", "complete", "settled"]);
	fake.control.failPut = true;
	const stored = fake.data.get(installation);
	await expect(commitKey(installation, await key(), candidate.spki)).rejects.toThrow("Quota");
	expect(fake.data.get(installation)).toBe(stored);
});
