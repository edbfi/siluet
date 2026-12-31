import { expect, test } from "bun:test";
import { matchOperation } from "./routes";
import type { Source } from "./source";

const operations: Source["operations"] = {
	"video.extend": { route: "POST /v1/videos/{video_id}/extend", output: "video" },
	"studio.{action}": { route: "POST /v1/studio/{action}", output: "image" },
};

test("accepts only plain actions in a route", () => {
	const name = (route: string) => matchOperation(operations, route)?.name;
	expect(name("/v1/studio/high-variation")).toBe("studio.high-variation");
	for (const route of [
		"/v1/studio/",
		"/v1/studio/../keys",
		"/v1/studio/a/b",
		"/v1/studio/{action}",
		"/v1/studio/high--variation",
	])
		expect(name(route)).toBeUndefined();
	expect(name("/v1/videos/{video_id}/extend")).toBe("video.extend");
});
