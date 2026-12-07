// C2PA 2.4 §A.3.7. Validate the embedded store's box structure to identify
// the removable metadata carrier. There is no signature or provenance verification.
const storeUuid = Buffer.from("6332706100110010800000aa00389b71", "hex");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function descriptionLabel(data: Buffer, start: number, end: number) {
	// C2PA 2.4 §11.1.4.1 requires both Label Present and Requestable. This profile
	// qualifies descriptions with no optional fields, including no Private salt box.
	const label = data.subarray(start + 25, end);
	if (data[start + 24] !== 0x03 || label.length < 2 || label.indexOf(0) !== label.length - 1)
		return;
	let decoded: string;
	try {
		decoded = utf8.decode(label.subarray(0, -1));
	} catch {
		return;
	}
	if (/[/;?#\uFEFF\uFFFF]/u.test(decoded)) return;
	for (let i = 0; i < decoded.length; i++) {
		const code = decoded.charCodeAt(i);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return;
	}
	return decoded;
}

export function isC2paStore(data: Buffer) {
	let remaining = 4096;
	function boxes(start: number, end: number, depth: number, root = false): boolean {
		if (end - start < 8 || depth > 16) return false;
		let hasManifest = false;
		for (let offset = start; offset < end; ) {
			if (--remaining < 0 || offset + 8 > end) return false;
			const length = data.readUInt32BE(offset);
			const limit = offset + length;
			if (length < 8 || limit > end) return false;
			const type = data.toString("latin1", offset + 4, offset + 8);
			if (root && (type !== "jumb" || limit !== end)) return false;
			if (type === "jumb") {
				hasManifest = true;
				const description = offset + 8;
				if (description + 25 > limit) return false;
				const size = data.readUInt32BE(description);
				if (
					size < 25 ||
					description + size >= limit ||
					data.toString("latin1", description + 4, description + 8) !== "jumd"
				)
					return false;
				const label = descriptionLabel(data, description, description + size);
				if (!label) return false;
				if (
					root &&
					(label !== "c2pa" || !data.subarray(description + 8, description + 24).equals(storeUuid))
				)
					return false;
				if (!boxes(description + size, limit, depth + 1)) return false;
			} else if (type === "jumd" || (depth === 1 && type !== "free")) {
				return false;
			}
			offset = limit;
		}
		return depth !== 1 || hasManifest;
	}
	return boxes(0, data.length, 0, true);
}
