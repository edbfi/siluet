import { expect, test } from "bun:test";
import { oneAtATime } from "./one-at-a-time";

test("work never overlaps, keeps its order and goes on after a failure", async () => {
	const alone = oneAtATime();
	const log: string[] = [];
	const work = (name: string, ms: number) => async () => {
		log.push(`${name} starts`);
		await Bun.sleep(ms);
		log.push(`${name} ends`);
		if (name === "a") throw new Error("a failed");
		return name;
	};
	const results = await Promise.allSettled([alone(work("a", 5)), alone(work("b", 0))]);
	expect(results.map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
	expect(log).toEqual(["a starts", "a ends", "b starts", "b ends"]);
});
