import { cp, rm } from "node:fs/promises";
import { TOTP } from "otpauth";
import type { PublicKey } from "../../src/lib/core/key-algorithms";
import type { ArgonProfile } from "../../src/lib/server/crypto/slot";
import { type Door, openDoor } from "../../src/lib/server/door";
import { createDisk } from "../../src/lib/server/files/disk";
import { createOwnerDirectory } from "./owner-directory";
import { type ScriptedProvider, scriptedProvider, testOutside, testStart } from "./studio";

export const password = "a sensible local passphrase";
/** A browser key by a short name, where nothing is signed. */
export const keyOf = (spki: string): PublicKey => ({ algorithm: "P-256", spki });
/** Quick, for tests only. */
export const profile: ArgonProfile = { memory: 64, passes: 1, lanes: 4 };

/** The whole way into a studio on its own directory, with a clock that only moves when it is told to. */
export async function testDoor({
	provider = scriptedProvider(),
	directory,
	at = testStart,
	...options
}: {
	provider?: ScriptedProvider;
	directory?: string;
	at?: number;
} & Partial<Parameters<typeof openDoor>[0]> = {}) {
	const folder = directory ?? (await createOwnerDirectory("siluet-door-"));
	const { clock, outside, network, bundled } = await testOutside(at);
	const locked = Promise.withResolvers<void>();
	const door: Door = await openDoor({
		directory: folder,
		origin: new URL("http://127.0.0.1:3000"),
		drivers: [provider.driver],
		bundled,
		network,
		now: () => clock.now,
		disk: createDisk(folder, () => outside.freeBytes),
		profile,
		onLocked: locked.resolve,
		...options,
	});
	/** Use the bearer, as a browser does as soon as it has the answer. */
	async function arrive<T extends { bearer: string }>(session: T) {
		await door.access?.session(session.bearer);
		return session;
	}
	return {
		door,
		provider,
		directory: folder,
		clock,
		outside,
		/** Resolves once the studio is locked and closed, as this process would end. */
		locked: locked.promise,
		claim: async (key = "a") =>
			arrive(await door.claim(door.createClaimToken(), "ada", password, keyOf(key))),
		/** Type the words that the recovery step asks for. */
		saveRecoveryKey(session: string) {
			const { recovery } = door;
			if (!recovery) throw new Error("There is no recovery step.");
			return door.confirmRecoveryKey(
				session,
				recovery.asked.map((position) => recovery.words[position]),
			);
		},
		/** Claim the studio and save its recovery key, so it is open. */
		async setUp(key = "a") {
			const session = await this.claim(key);
			const words = door.recovery?.words.join(" ") ?? "";
			await this.saveRecoveryKey(session.digest);
			return { ...session, words };
		},
		async signIn(key = "a", how: Parameters<Door["signIn"]>[3] = {}) {
			const result = await door.signIn("ada", password, keyOf(key), how);
			if (result.kind !== "session") throw new Error("Expected a session.");
			return arrive(result);
		},
		studio() {
			if (!door.studio) throw new Error("The studio is not open.");
			return door.studio;
		},
		/** The next process on this directory, once this one has ended. */
		async restart(more: Partial<Parameters<typeof testDoor>[0]> = {}) {
			await door.close();
			return testDoor({ provider, directory: folder, at: clock.now, ...options, ...more });
		},
		/** What a crash at this instant leaves behind, opened by another process. */
		async crash() {
			const copy = await createOwnerDirectory("siluet-crash-");
			await cp(folder, copy, { recursive: true });
			return testDoor({ provider, directory: copy, at: clock.now });
		},
		async [Symbol.asyncDispose]() {
			await door.close();
			for (const path of [folder, bundled]) await rm(path, { recursive: true, force: true });
		},
	};
}
export type TestDoor = Awaited<ReturnType<typeof testDoor>>;

/** Set up an authenticator from this session, up to its first code. */
export async function prepareFactor({ door, clock }: TestDoor, session: string) {
	const security = door.access?.security;
	const setup = await security?.change("enable", session, password, "");
	if (!security || setup?.kind !== "candidate") throw new Error("Expected an authenticator.");
	const totp = new TOTP({ secret: setup.manual });
	const code = (at = clock.now) => totp.generate({ timestamp: at });
	return { code, activate: () => security.activate(session, setup.digest, code()) };
}
/** Turn on two-step sign-in from this session. `code` gives one from the authenticator. */
export async function enableFactor(test: TestDoor, session: string) {
	const { code, activate } = await prepareFactor(test, session);
	const changed = await activate();
	await test.door.access?.session(changed.bearer);
	return { ...changed, code };
}
