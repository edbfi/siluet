/** The maximum positioned Save fixture has a 5,000 × 4,000 PNG for each member. */
export function maximumLayerStatus(taskId: string, job = "original") {
	const lines = Array.from({ length: 32 }, (_, line) => ({
		bounding_box: {
			absolute: [500, 400 + line * 80, 4500, 472 + line * 80],
			normalized: [100, 100 + line * 20, 900, 118 + line * 20],
		},
		runs: [`Harbor forecast ${String(line + 1).padStart(2, "0")} `, "rain after midnight"].map(
			(text, index) => ({
				text,
				style: {
					similar_font_family: "Source Sans Pro",
					foreground_color: index ? "#FF6347FF" : "#182245FF",
					bold: index === 0,
					italic: false,
					underline: false,
					strikethrough: false,
					shadow: false,
					translucent: false,
				},
			}),
		),
	}));
	const text = lines.map(({ runs }) => runs.map(({ text }) => text).join("")).join("\n");
	const files = Array.from({ length: 15 }, (_, position) => {
		// The base arrives first, followed by overlays in reverse stack order.
		const index = position === 0 ? 0 : 15 - position;
		const url = `https://93.184.216.34/${job}/${index}.png?signature=`;
		return {
			file_url: url.padEnd(8128, "a"),
			file_type: "image",
			format: "png",
			content_type: "image/png",
			width: 5000,
			height: 4000,
			file_size: 80 * 1024 * 1024,
			layer: {
				z_index: index,
				...(index && {
					name: `Layer ${index}`,
					description: "Harbor with ocean and hills",
					bounding_box: { absolute: [500, 300, 4500, 3700], normalized: [100, 75, 900, 925] },
					text_recognition: { text, lines },
				}),
			},
		};
	});
	return JSON.stringify({
		code: 200,
		data: { task_id: taskId, status: "finished", credits_amount: 106.6, files },
	});
}

/** Split the last byte so the reader must count across chunks. */
export function chunkedLayerStatus(json: string, length: number) {
	const bytes = new TextEncoder().encode(json);
	if (bytes.length > length) throw new Error("Layer status fixture exceeds its target size.");
	const padded = new Uint8Array(length).fill(32);
	padded.set(bytes);
	return new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(padded.subarray(0, -1));
				controller.enqueue(padded.subarray(-1));
				controller.close();
			},
		}),
	);
}
