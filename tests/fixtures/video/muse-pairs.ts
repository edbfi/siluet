// Keep the expected pair matrix independent of the composer and serializer.
const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "5:4", "4:5", "21:9"];
export const musePairs = [2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap((duration) =>
	ratios.map((aspect_ratio) => ({
		duration,
		aspect_ratio,
		valid: duration === 10 || !["5:4", "4:5", "21:9"].includes(aspect_ratio),
	})),
);
