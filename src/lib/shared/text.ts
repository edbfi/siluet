/** The text with its first character uppercased, for a label at the start of a sentence. */
export const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A whole number with its thousands separated, as the studio shows counts and byte sizes. */
export const grouped = (value: number) => value.toLocaleString("en-US");
