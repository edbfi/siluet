import { randomBytes, timingSafeEqual } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import encodeQR from "qr";
import { digestOf } from "./credentials";

const periodMs = 30_000;

function totp(seed: Buffer, label = "Owner") {
	return new TOTP({
		secret: new Secret({ buffer: Uint8Array.from(seed).buffer }),
		issuer: "Siluet",
		label,
		algorithm: "SHA1",
		digits: 6,
		period: periodMs / 1000,
	});
}

/** What an authenticator app needs to add this studio. */
export function setupMaterial(seed: Buffer, installation: string) {
	const profile = totp(seed, installation.slice(0, 8));
	return { manual: profile.secret.base32, qr: encodeQR(profile.toString(), "data-url") };
}

/** The time step a code belongs to, or null when it is wrong or not later than `used`. */
export function checkStep(seed: Buffer, code: string, now: number, used: number) {
	if (!/^\d{6}$/.test(code)) return null;
	const profile = totp(seed);
	const given = Buffer.from(code);
	const current = Math.floor(now / periodMs);
	const matches = [current - 1, current, current + 1].filter(
		(step) =>
			step >= 0 &&
			timingSafeEqual(Buffer.from(profile.generate({ timestamp: step * periodMs })), given),
	);
	return matches.length === 1 && matches[0] > used ? matches[0] : null;
}

/** What is stored for a recovery code, or null when the text cannot be one. */
export function recoveryDigest(installation: string, code: string) {
	const digits = code.replaceAll("-", "").toUpperCase();
	return /^[0-9A-F]{32}$/.test(digits) ? digestOf(`recovery\0${installation}\0${digits}`) : null;
}

export const createRecoveryCodes = () =>
	Array.from({ length: 10 }, () =>
		randomBytes(16)
			.toString("hex")
			.toUpperCase()
			.replace(/(.{4})(?=.)/g, "$1-"),
	);
