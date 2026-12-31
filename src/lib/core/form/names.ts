/** The words of a field's name, in lower case: `lastFrame_url` gives `last`, `frame`, `url`. */
export function wordsOf(name: string) {
	return name
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.split(/[^A-Za-z\d]+/)
		.filter(Boolean)
		.map((word) => word.toLowerCase());
}

const spelled: Record<string, string> = {
	cfg: "CFG",
	fps: "FPS",
	hd: "HD",
	hdr: "HDR",
	id: "ID",
	ids: "IDs",
	pdf: "PDF",
	url: "URL",
	urls: "URLs",
};

/** Words as they stand in the page, such as `Last frame URL`. */
export function sentence(words: string[]) {
	const text = words.map((word) => spelled[word] ?? word).join(" ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A readable form of a field's name, for a field without a title. */
export function readableName(name: string) {
	const words = wordsOf(name);
	if (words.length === 1 && words[0] === "n") return "Count";
	const last = words.at(-1);
	const rest = words.slice(0, -1);
	const noun = rest.at(-1);
	// `mask_url` holds a mask, whichever way it is sent.
	if (noun && (last === "url" || last === "uri")) return sentence(rest);
	if (noun && (last === "urls" || last === "uris"))
		return sentence([...rest.slice(0, -1), noun.endsWith("s") ? noun : `${noun}s`]);
	return sentence(words) || name;
}

/** The label for one entry of a list: `Reference images` gives `Reference image`. */
export function singular(label: string) {
	return /[^s]s$/.test(label) ? label.slice(0, -1) : label;
}
