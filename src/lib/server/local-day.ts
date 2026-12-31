/** The day on this computer, such as `2026-12-31`, for file names. */
export function localDay(time: number) {
	const date = new Date(time);
	const two = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
