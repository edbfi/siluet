/** Runs the work it is given in order, each only after the one before it has ended. */
export function oneAtATime() {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(work: () => Promise<T>): Promise<T> => {
		const result = tail.then(work);
		tail = result.catch(() => {});
		return result;
	};
}
