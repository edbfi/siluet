import { expect, test } from "bun:test";
import { bearerMs, createBearers } from "./bearers";

test("a bearer lasts ten minutes on the monotonic clock", () => {
	let now = 0;
	const bearers = createBearers(() => now);
	const bearer = bearers.issue("session-a");
	expect(bearer).toMatch(/^[\w-]{43}$/);
	now += bearerMs - 1;
	expect(bearers.session(bearer)).toBe("session-a");
	now += 1;
	expect(bearers.session(bearer)).toBeNull();
	expect(bearers.session("not a bearer")).toBeNull();
	expect(bearers.session(null)).toBeNull();
});

test("a session keeps its newest 64 bearers", () => {
	const bearers = createBearers(() => 0);
	const issued = Array.from({ length: 65 }, () => bearers.issue("session-a"));
	expect(bearers.session(issued[0])).toBeNull();
	expect(bearers.session(issued[1])).toBe("session-a");
	expect(bearers.session(issued[64])).toBe("session-a");
	const other = bearers.issue("session-b");
	expect(bearers.session(other)).toBe("session-b");
});

test("previous retires only a bearer of the same session", () => {
	const bearers = createBearers(() => 0);
	const a = bearers.issue("session-a");
	const b = bearers.issue("session-b");
	bearers.retire(b, "session-a");
	expect(bearers.session(b)).toBe("session-b");
	bearers.retire(a, "session-a");
	expect(bearers.session(a)).toBeNull();
	bearers.retire(undefined, "session-a");
	bearers.endSessions(["session-b", "unknown"]);
	expect(bearers.session(b)).toBeNull();
});

test("ending a session signals whatever it has open", () => {
	const bearers = createBearers(() => 0);
	const signal = bearers.ended("session-a");
	bearers.issue("session-a");
	expect(bearers.ended("session-a")).toBe(signal);
	bearers.endSessions(["session-b"]);
	expect(signal.aborted).toBe(false);
	bearers.endSessions(["session-a"]);
	expect(signal.aborted).toBe(true);
});
