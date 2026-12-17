// UUIDv6 or UUIDv7 starts with a timestamp. Nearby jobs can share the first eight digits.
// These labels are for display only. Lookups and actions use the full ID.
const timeOrdered = /^[0-9a-f]{8}-[0-9a-f]{4}-[67][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function jobSuffix(id: string) {
	return timeOrdered.test(id) ? id.slice(-8) : undefined;
}

export function shortJobId(id: string) {
	return jobSuffix(id) ?? id.slice(0, 8);
}
