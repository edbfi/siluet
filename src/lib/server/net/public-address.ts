// IANA Global Unicast Address Space. Adjacent allocated blocks are merged into
// inclusive ranges of the first 32 bits. Special-purpose entries are handled below.
// Refresh these ranges when IANA allocates new blocks within 2000::/3.
// https://www.iana.org/assignments/ipv6-unicast-address-assignments
const allocatedRanges = [
	[0x2001_0200, 0x2001_0fff],
	[0x2001_1200, 0x2001_4dff],
	[0x2001_5000, 0x2001_5fff],
	[0x2001_8000, 0x2001_bfff],
	[0x2003_0000, 0x2003_3fff],
	[0x2400_0000, 0x241f_ffff],
	[0x2600_0000, 0x2610_01ff],
	[0x2620_0000, 0x2620_01ff],
	[0x2630_0000, 0x263f_ffff],
	[0x2800_0000, 0x280f_ffff],
	[0x2a00_0000, 0x2a1f_ffff],
	[0x2c00_0000, 0x2c0f_ffff],
] as const;

const ietfAnycast = new Set(["[2001:1::1]", "[2001:1::2]", "[2001:1::3]"]);

function isPublicIpv6(hostname: string): boolean {
	// URL.hostname has validated and canonicalized this IPv6 literal.
	const hextets = hostname.slice(1, -1).split(":", 3);
	const [first, second, third] = hextets.map((hextet) => Number.parseInt(hextet, 16) || 0);
	const prefix = first * 0x10000 + second;

	// Only the explicitly globally reachable assignments in the IETF /23 qualify.
	// https://www.iana.org/assignments/iana-ipv6-special-registry
	if (prefix >= 0x2001_0000 && prefix < 0x2001_0200) {
		return (
			ietfAnycast.has(hostname) ||
			second === 3 ||
			(second === 4 && third === 0x112) ||
			(second >= 0x20 && second <= 0x3f)
		);
	}
	if (prefix === 0x2001_0db8) return false;
	return allocatedRanges.some(([start, end]) => prefix >= start && prefix <= end);
}

// These are reserved for local, non-DNS or infrastructure use.
// https://www.iana.org/assignments/special-use-domain-names
const reservedDomains = new Set([
	"alt",
	"arpa",
	"example",
	"internal",
	"invalid",
	"local",
	"localhost",
	"onion",
	"test",
]);

function isPublicIpv4(address: string) {
	const [first, second, third] = address.split(".").map(Number);
	return !(
		first === 0 ||
		first === 10 ||
		first === 127 ||
		first >= 224 ||
		(first === 100 && second >= 64 && second <= 127) ||
		(first === 169 && second === 254) ||
		(first === 172 && second >= 16 && second <= 31) ||
		(first === 192 && second === 168) ||
		(first === 192 && second === 88 && third === 99) ||
		(first === 192 && second === 0 && (third === 0 || third === 2)) ||
		(first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100))) ||
		(first === 203 && second === 0 && third === 113)
	);
}

/** Whether a URL's host is a public address, or a name that could lead to one. */
export function isPublicHost(hostname: string) {
	const host = hostname.replace(/\.$/, "");
	if (host.startsWith("[")) return isPublicIpv6(host);
	if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isPublicIpv4(host);
	const labels = host.split(".");
	return (
		labels.length > 1 &&
		labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
		!reservedDomains.has(labels[labels.length - 1])
	);
}
