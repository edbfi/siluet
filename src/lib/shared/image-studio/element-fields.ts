/** Both element wires: Kling Image 4.0 lists the views, and O1 and O3 name the frontal one. */
export type ElementFields = {
	readonly kling_elements?: readonly { readonly element_input_urls: readonly string[] }[];
	readonly elements?: readonly {
		readonly frontal_image_url: string;
		readonly reference_image_urls?: readonly string[];
	}[];
};

export function namedElement([frontal_image_url, ...rest]: readonly string[]) {
	return { frontal_image_url, ...(rest.length && { reference_image_urls: rest }) };
}

/** Rebuild each element from its mapped views, in order. No other field is copied. */
export function mapElements(
	{ kling_elements, elements }: ElementFields,
	map: (views: readonly string[]) => string[],
) {
	return {
		...(kling_elements && {
			kling_elements: kling_elements.map((element) => ({
				element_input_urls: map(element.element_input_urls),
			})),
		}),
		...(elements && {
			elements: elements.map((element) =>
				namedElement(map([element.frontal_image_url, ...(element.reference_image_urls ?? [])])),
			),
		}),
	};
}
