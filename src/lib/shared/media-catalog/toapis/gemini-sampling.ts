import type { AdmittedPage, DescriptorField } from "./descriptor";

// G10. A re-pin needs a fresh review. Pro's example supplies 1 but gives no default.
const evidence = new Map([
	[
		"gemini-2.5-flash-image-official",
		{
			digest: "d45eb6eab3249276a07d6a6d694d88b5ab545dc10c1c195d4838851dc6452254",
			temperatureLine: 97,
			topPLine: 103,
			temperature: 1,
		},
	],
	[
		"gemini-3-pro-image-official",
		{
			digest: "0135fb6feaa60c4b1724d98299e374d95836c2d8033a467d17d511b55485097e",
			temperatureLine: 105,
			topPLine: 111,
			temperature: undefined,
		},
	],
	[
		"gemini-3.1-flash-image-official",
		{
			digest: "6de977fb52a139f8413f60f2a7365569a934edbffb8590c4670990129cc8f10e",
			temperatureLine: 100,
			topPLine: 106,
			temperature: 1,
		},
	],
]);

export function samplingPage(model: string, operation: string, digest: string) {
	const pin = evidence.get(model);
	return (
		!!pin &&
		(operation === "text-to-image" || operation === "reference-image-edit") &&
		pin.digest === digest
	);
}

/** Check the typed evidence before either coverage or the composer reads it. */
export function samplingFields(
	page: AdmittedPage,
	model: string,
	operation: string,
	fields: DescriptorField[],
) {
	const pin = evidence.get(model);
	const sampling = fields.filter(
		({ wire }) => wire === "metadata.temperature" || wire === "metadata.topP",
	);
	if (pin || sampling.length) {
		const matches = (wire: string, line: number, max: number, expected?: number) => {
			const field = sampling.find((field) => field.wire === wire);
			return (
				field?.kind === "number" &&
				field.optional === true &&
				!field.gap &&
				field.min === 0 &&
				field.max === max &&
				field.default === expected &&
				field.preselect === undefined &&
				!field.values &&
				field.quote.line === line &&
				field.quote.quote ===
					(max === 1
						? "Range: `0.0` - `1.0`, default `0.95`"
						: expected === undefined
							? "Range: `0.0` - `2.0`"
							: "Range: `0.0` - `2.0`, default `1.0`")
			);
		};
		if (
			!pin ||
			!page.models.includes(model) ||
			!samplingPage(model, operation, page.markdownSha256) ||
			sampling.length !== 2 ||
			!matches("metadata.temperature", pin.temperatureLine, 2, pin.temperature) ||
			!matches("metadata.topP", pin.topPLine, 1, 0.95)
		)
			throw new Error(`Revalidate sampling evidence for ${model} ${operation}.`);
	}
	return fields.map(
		(field): DescriptorField =>
			field.kind === "number" && !sampling.includes(field) && !field.gap
				? { ...field, gap: { state: "pending", reason: "ToAPIs number option awaiting review" } }
				: field,
	);
}
