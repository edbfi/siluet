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
	const [{ recoverOwner }, { openStorage }, { hashPassword }, { dataDirectory }] =
		await Promise.all([
			import("../src/lib/server/owner/recover"),
			import("../src/lib/server/storage/storage"),
			import("../src/lib/server/owner/credentials"),
			import("../src/lib/server/storage/data-directory"),
		]);
	const storage = await openStorage(dataDirectory(), "recovery");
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
			if (Buffer.byteLength(line) > 1024 || pending.length > 2) {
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
	try {
		for (const signal of signals) process.on(signal, abort);
		output.write("If forcibly terminated, type stty sane and press Enter to restore input echo.\n");
		input.setRawMode(true);
		input.setEncoding("utf8");
		input.on("data", receive);
		input.once("end", abort);
		const password = await prompt("New password: ");
		if (password !== (await prompt("Confirm password: ")))
			throw new RecoveryError("Passwords did not match.");
		const hash = await hashPassword(password);
		ensureActive();
		const lost = await recoverOwner(storage, hash);
		output.write("Access restored. Start Siluet and sign in with your new password.\n");
		if (lost)
			output.write(
				"The key file was missing or empty, so connect your providers and the prompt enhancer again in Settings. Prompts that were encrypted with the old key are gone, and jobs that still needed one end as Not sent. Then choose Resume for any jobs marked Paused, and Save now for jobs marked Not saved.\n",
			);
	} finally {
		input.off("end", abort);
		input.off("data", receive);
		input.pause();
		try {
			input.setRawMode(raw);
		} finally {
			for (const signal of signals) process.off(signal, abort);
			await storage.close();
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
