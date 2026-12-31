import { requireSupportedPlatform, UnsupportedPlatformError } from "../src/lib/server/platform";

/** Its message is safe to print. Other errors can contain local paths and query values. */
class RecoveryError extends Error {}

async function main() {
	// Refuse before loading storage and its native bindings.
	requireSupportedPlatform();
	// Files recovery creates or rewrites are the owner's alone.
	process.umask(0o077);
	const input = process.stdin,
		output = process.stderr;
	if (!input.isTTY || !output.isTTY)
		throw new RecoveryError("Run recovery from an interactive terminal.");
	const [{ openRecovery }, { dataDirectory }] = await Promise.all([
		import("../src/lib/server/owner/recover"),
		import("../src/lib/server/storage/data-directory"),
	]);
	const recovery = await openRecovery(dataDirectory());
	const raw = !!input.isRaw;
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
	let cancelled = false;
	const abort = () => {
		cancelled = true;
		input.emit("siluet:cancel");
	};
	const ensureActive = () => {
		if (cancelled) throw new RecoveryError("Recovery cancelled.");
	};
	const pending: string[] = [];
	// A recovery key can be pasted with each word on a line of its own.
	const maxLines = 30;
	// A password of 1024 bytes can take three times as many before it is normalized.
	const maxLineBytes = 3 * 1024;
	let line = "",
		skipLf = false,
		listener: (() => void) | undefined;
	const receive = (chunk: string) => {
		for (const char of chunk) {
			if (char === "\u0003" || char === "\u0004") {
				abort();
				return;
			}
			if (char === "\n" && skipLf) {
				skipLf = false;
				continue;
			}
			skipLf = char === "\r";
			if (char === "\r" || char === "\n") {
				pending.push(line);
				line = "";
			} else if (char === "\b" || char === "\u007f") {
				line = Array.from(line).slice(0, -1).join("");
			} else line += char;
			if (Buffer.byteLength(line) > maxLineBytes || pending.length > maxLines) {
				abort();
				return;
			}
		}
		listener?.();
	};
	async function prompt(label: string) {
		output.write(label);
		ensureActive();
		if (!pending.length)
			await new Promise<void>((resolve, reject) => {
				const cleanup = () => {
					listener = undefined;
					input.off("siluet:cancel", stop);
				};
				const stop = () => {
					cleanup();
					reject(new RecoveryError("Recovery cancelled."));
				};
				listener = () => {
					if (pending.length) {
						cleanup();
						resolve();
					}
				};
				input.once("siluet:cancel", stop);
			});
		ensureActive();
		output.write("\n");
		const value = pending.shift();
		if (value === undefined) throw new RecoveryError("Recovery cancelled.");
		return value;
	}
	/** Ask until there are 24 words, however they are split into lines. */
	async function promptWords() {
		recovery.requireRecoveryKey();
		let words = await prompt("Recovery key, all 24 words: ");
		for (;;) {
			const count = words.match(/[a-z]+/gi)?.length ?? 0;
			if (count >= 24) return words;
			words += ` ${await prompt(`${count} of 24 words. Go on: `)}`;
		}
	}
	async function newPassword(check: (password: string) => void) {
		const password = await prompt("New password: ");
		check(password);
		if (password !== (await prompt("Confirm password: ")))
			throw new RecoveryError("Passwords did not match.");
		return password;
	}
	let studio: Awaited<ReturnType<typeof recovery.open>> | undefined;
	try {
		for (const signal of signals) process.on(signal, abort);
		output.write("If forcibly terminated, type stty sane and press Enter to restore input echo.\n");
		input.setRawMode(true);
		input.setEncoding("utf8");
		input.on("data", receive);
		input.once("end", abort);
		output.write("1  Set a new password with your recovery key\n2  Turn off two-step sign-in\n");
		const choice = (await prompt("Type 1 or 2, then press Enter: ")).trim();
		if (choice !== "1" && choice !== "2") throw new RecoveryError("Type 1 or 2.");
		if (choice === "1") {
			studio = await recovery.open({ words: await promptWords() });
			ensureActive();
			output.write(`Your username is ${studio.username}.\n`);
			const password = await newPassword(studio.check);
			ensureActive();
			await studio.setPassword(password);
			output.write("Password changed. Start Siluet and sign in with it.\n");
			if (studio.hasFactor)
				output.write("Two-step sign-in is still on. Run this again to turn it off.\n");
		} else {
			const username = (await prompt("Username, or only Enter to use your recovery key: ")).trim();
			studio = await recovery.open(
				username
					? { username, password: await prompt("Password: ") }
					: { words: await promptWords() },
			);
			ensureActive();
			await studio.turnOffFactor();
			output.write("Two-step sign-in is off. Start Siluet and sign in with your password.\n");
		}
	} finally {
		input.off("end", abort);
		input.off("data", receive);
		input.pause();
		try {
			input.setRawMode(raw);
		} finally {
			for (const signal of signals) process.off(signal, abort);
			await studio?.close();
			recovery.release();
		}
	}
}
if (import.meta.main)
	main().catch((error: unknown) => {
		const known =
			error instanceof Error &&
			(error instanceof RecoveryError ||
				error instanceof UnsupportedPlatformError ||
				["AccessError", "DirectoryError"].includes(error.name));
		console.error(
			known
				? error.message
				: "Recovery could not finish. Check that Siluet is stopped and its data directory is complete.",
		);
		process.exitCode = 1;
	});
