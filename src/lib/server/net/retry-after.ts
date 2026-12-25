// RFC 9110 §10.2.3 Retry-After: delay-seconds or an HTTP-date (§5.6.7), at most 64 characters.
const days = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const longDays = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";
const months = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const time = "(\\d{2}):(\\d{2}):(\\d{2})";
const imfFixdate = new RegExp(`^${days}, (\\d{2}) ${months} (\\d{4}) ${time} GMT$`);
const rfc850 = new RegExp(`^${longDays}, (\\d{2})-${months}-(\\d{2}) ${time} GMT$`);
const asctime = new RegExp(`^${days} ${months} ([ \\d]\\d) ${time} (\\d{4})$`);
const monthIndex = (name: string) => "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(name) / 3;

function utc(year: number, month: string, day: number, h: string, m: string, s: string) {
	const [hours, minutes, seconds] = [h, m, s].map(Number);
	if (hours > 23 || minutes > 59 || seconds > 60) return undefined;
	const at = Date.UTC(year, monthIndex(month), day, hours, minutes, Math.min(seconds, 59));
	// Refuse a day the month does not have instead of rolling it over.
	return new Date(at).getUTCDate() === day ? at : undefined;
}

function httpDate(value: string, now: number) {
	let match = imfFixdate.exec(value);
	if (match) return utc(Number(match[3]), match[2], Number(match[1]), match[4], match[5], match[6]);
	match = rfc850.exec(value);
	if (match) {
		// RFC 9110: a two-digit year more than 50 years in the future is in the past century.
		const current = new Date(now).getUTCFullYear();
		let year = Math.floor(current / 100) * 100 + Number(match[3]);
		if (year > current + 50) year -= 100;
		return utc(year, match[2], Number(match[1]), match[4], match[5], match[6]);
	}
	match = asctime.exec(value);
	if (match) return utc(Number(match[6]), match[1], Number(match[2]), match[3], match[4], match[5]);
	return undefined;
}

/** A longer delay reads as this, about 24.8 days: every hold caps far below it. */
const longestMs = 2 ** 31 - 1;

/**
 * A valid `Retry-After` as milliseconds from `now`, at most `longestMs`. An invalid, past or
 * zero value counts as absent and gives `null`.
 */
export function retryAfterMs(value: string | null | undefined, now: number): number | null {
	if (!value || value.length > 64) return null;
	if (/^\d+$/.test(value)) {
		const ms = Number(value) * 1000;
		return ms > 0 ? Math.min(ms, longestMs) : null;
	}
	const at = httpDate(value, now);
	return at !== undefined && at > now ? Math.min(at - now, longestMs) : null;
}
