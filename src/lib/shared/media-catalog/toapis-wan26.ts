type WanKey =
	Partial<Record<"provider" | "route" | "model" | "operation", unknown>> | null | undefined;

export function isWan26Generation(key: WanKey) {
	return (
		key?.provider === "toapis" &&
		key.route === "POST /v1/videos/generations" &&
		key.model === "wan2.6" &&
		(key.operation === "first-frame-to-video" || key.operation === "text-to-video")
	);
}

export function isWan26Frame(key: WanKey) {
	return isWan26Generation(key) && key?.operation === "first-frame-to-video";
}
