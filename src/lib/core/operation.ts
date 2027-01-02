/**
 * Match a published operation name, or its documented route. Only a placeholder in the name
 * varies with the action. Other route placeholders name input fields and match literally.
 */
export function resolveOperation(name: string, value: string, pattern = name) {
	const placeholder = /\{\w+\}/.exec(name)?.[0];
	if (!placeholder) return pattern === value ? { name } : undefined;
	const [before = "", after, extra] = pattern.split(placeholder);
	if (
		after === undefined ||
		extra !== undefined ||
		!value.startsWith(before) ||
		!value.endsWith(after)
	)
		return;
	const action = value.slice(before.length, value.length - after.length);
	// One hyphen between words, so no two actions read the same.
	if (action.length > 40 || !/^[a-z]+(?:-[a-z]+)*$/.test(action)) return;
	return { name: name.replace(placeholder, action), action };
}
