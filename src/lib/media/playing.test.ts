import { expect, test } from "bun:test";
import { watchPlayers } from "./playing.ts";

test("a player counts only while it moves on", () => {
	const video = { paused: true, currentTime: 0 };
	const other = { paused: true, currentTime: 0 };
	const isPlaying = watchPlayers(() => [other, video]);
	expect(isPlaying()).toBe(false);
	Object.assign(video, { paused: false, currentTime: 2 });
	expect(isPlaying()).toBe(true);
	// Its connection broke.
	expect(isPlaying()).toBe(false);
	video.currentTime = 1;
	expect(isPlaying()).toBe(true);
	// Moved by hand while it is paused.
	Object.assign(video, { paused: true, currentTime: 5 });
	expect(isPlaying()).toBe(false);
});
