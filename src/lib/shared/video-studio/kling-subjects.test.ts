import { expect, test } from "bun:test";
import { slotPlaceholder } from "../image-studio/file-edit";
import {
	isSubjectList,
	missingSubjects,
	type NamedSubject,
	nextSubject,
	type SubjectProblems,
	subjectInput,
	subjectProblems,
	trimSubjects,
	validSubjectInput,
} from "./kling-subjects";

const link = (name: string) => `https://media.example.org/${name}`;
const views = [link("front"), link("side")];

test("a subject keeps its number, and a removed number never comes back", () => {
	let last = 0;
	let subjects: { name: string }[] = [];
	const add = () => {
		last = nextSubject(last, subjects);
		subjects.push({ name: `element_${last}` });
	};
	add();
	add();
	add();
	subjects = subjects.slice(1);
	expect(missingSubjects("@element_1 greets @element_2, then @element_1", subjects)).toEqual([
		"@element_1",
	]);
	add();
	expect(subjects.map(({ name }) => name)).toEqual(["element_2", "element_3", "element_4"]);
	// Even with nothing left, the numbers go on.
	subjects = [];
	add();
	expect(subjects).toEqual([{ name: "element_5" }]);
});

test("a number that contains or starts another name in use is skipped", () => {
	expect(nextSubject(9, [{ name: "element_1" }])).toBe(20);
	expect(nextSubject(9, [{ name: "element_2" }])).toBe(10);
	expect(nextSubject(19, [{ name: "element_2" }, { name: "element_3" }])).toBe(40);
	expect(missingSubjects("@element_12 and @element_1", [{ name: "element_1" }])).toEqual([
		"@element_12",
	]);
	// A tag is read whole. Punctuation ends it.
	expect(
		missingSubjects("@element_1foo, @element_1é and @element_1's hat", [{ name: "element_1" }]),
	).toEqual(["@element_1foo", "@element_1é"]);
	// The browser and Queue agree far beyond any number a draft can reach.
	const far = nextSubject(999, []);
	expect(isSubjectList([{ name: `element_${far}`, clip: "x" }])).toBeTrue();
	expect(isSubjectList([{ name: `element_${10 ** 12}`, clip: "x" }])).toBeFalse();
});

test("each problem names its subject, and equal frames are allowed", () => {
	const image = { name: "element_2", views };
	const clip = { name: "element_3", clip: link("walk.mp4") };
	const frames = [link("start"), link("start")];
	expect(subjectProblems([image, clip], frames)).toEqual({});
	expect(
		subjectProblems(trimSubjects([{ ...image, description: ` ${"é".repeat(100)} ` }]), frames),
	).toEqual({});
	const cases: [NamedSubject, SubjectProblems[string]][] = [
		[{ ...image, views: views.slice(1) }, "views"],
		[{ ...image, views: ["a", "b", "c", "d", "e"].map(link) }, "views"],
		[{ ...image, views: [views[0], "ftp://media.example.org/side"] }, "link"],
		[{ ...image, views: [views[0], ` ${views[0]} `] }, "repeat"],
		[{ ...image, views: [views[0], frames[0]] }, "repeat"],
		[{ ...image, description: "x".repeat(101) }, "description"],
		[{ ...image, description: "\ud800" }, "description"],
		[{ ...clip, clip: "" }, "clip"],
		[{ ...image, views: [] }, "views"],
		[{ ...clip, clip: "ftp://media.example.org/walk.mp4" }, "clip"],
		// The browser and Queue refuse the same links.
		[{ ...image, views: [views[0], slotPlaceholder(1)] }, "link"],
		[{ ...image, views: [views[0], link("\ud800")] }, "link"],
		[{ ...clip, clip: link("\udc00.mp4") }, "clip"],
		[{ ...clip, clip: slotPlaceholder(2) }, "clip"],
		[{ ...clip, clip: "https://user:pass@media.example.org/walk.mp4" }, "clip"],
	];
	for (const [subject, code] of cases)
		expect(subjectProblems(trimSubjects([subject]), frames)).toEqual({
			[code === "description" ? `${subject.name}-text` : subject.name]: code,
		});
	for (const frame of ["", "ftp://media.example.org/end", slotPlaceholder(2)])
		expect([frame, subjectProblems([image], [frames[0], frame])]).toEqual([
			frame,
			{ frames: "frames" },
		]);
	expect(subjectProblems([], [slotPlaceholder(1)])).toEqual({});
	// A frame's link keeps the rules it has without subjects. A subject's link is stricter.
	const upper = link("start").replace("https", "HTTPS");
	expect(subjectProblems([image], [upper, frames[1]])).toEqual({});
	expect(validSubjectInput(subjectInput([image]), [upper, frames[1]])).toBeTrue();
	expect(subjectProblems([{ ...clip, clip: upper }], frames)).toEqual({ element_3: "clip" });
	expect(subjectProblems([image, { ...clip, clip: views[1] }], frames)).toEqual({
		element_3: "repeat",
	});
	// Each subject explains itself, not only the first.
	expect(
		subjectProblems([{ name: "element_1", views: [] }, image, { ...clip, clip: "" }], ["", ""]),
	).toEqual({ frames: "frames", element_1: "views", element_3: "clip" });
});

test("the wire keeps the names and refuses every other shape", () => {
	const frames = [link("start"), link("end")];
	const wire = subjectInput([
		{ name: "element_2", description: " a courier ", views: views.map((url) => ` ${url}`) },
		{ name: "element_4", description: "  ", clip: link("walk.mp4?sig=1") },
	]);
	expect(JSON.stringify(wire)).toBe(
		JSON.stringify([
			{ name: "element_2", description: "a courier", element_input_urls: views },
			{ name: "element_4", element_input_video_urls: [link("walk.mp4?sig=1")] },
		]),
	);
	expect(validSubjectInput(wire, frames)).toBeTrue();
	const [first, second] = wire;
	for (const value of [
		undefined,
		[],
		{},
		[...wire, { ...first, name: "element_5" }],
		[null],
		[{ ...first, name: "robot" }],
		[{ ...first, name: "element_0" }],
		[first, { ...second, name: "element_2" }],
		[first, { ...second, name: "element_21" }],
		[{ ...first, element_input_video_urls: [link("x")] }],
		[{ ...second, element_input_video_urls: [link("x"), link("y")] }],
		[{ ...first, element_input_urls: [views[0], ""] }],
		[{ ...first, element_input_urls: [views[0], ` ${views[1]}`] }],
		[{ ...first, element_input_urls: [views[0], frames[1]] }],
		[{ ...first, description: "" }],
		[{ ...first, description: "x".repeat(101) }],
		[{ ...first, voice: "a" }],
		[{ name: "element_2" }],
	])
		expect([JSON.stringify(value), validSubjectInput(value, frames)]).toEqual([
			JSON.stringify(value),
			false,
		]);
	const many = ["1", "2", "3", "4"].map((n) => ({
		name: `element_${n}`,
		element_input_video_urls: [link(n)],
	}));
	expect(validSubjectInput(many.slice(1), frames)).toBeTrue();
	expect(validSubjectInput(many, frames)).toBeFalse();
});

test("a subject is measured as it is sent, without padding or empty lines", () => {
	const long = link("x".repeat(8192 - link("").length));
	const padded = [
		{ name: "element_1", views: [` ${long}`, "", ` ${views[1]} `], description: " ".repeat(9000) },
		{
			name: "element_2",
			clip: ` ${link("walk.mp4")}`,
			description: `${" ".repeat(9000)}a courier`,
		},
	];
	expect(isSubjectList(padded)).toBeFalse();
	// As the browser serializes it, where an absent field is left out.
	const sent = JSON.parse(JSON.stringify(trimSubjects(padded)));
	expect(sent).toEqual([
		{ name: "element_1", views: [long, views[1]] },
		{ name: "element_2", clip: link("walk.mp4"), description: "a courier" },
	]);
	expect(isSubjectList(sent)).toBeTrue();
	expect(subjectProblems(sent, [link("start"), link("end")])).toEqual({});
});

test("links and description are explained apart", () => {
	const subject = { name: "element_1", views: views.slice(1), description: "x".repeat(101) };
	expect(subjectProblems([subject], [link("start"), link("end")])).toEqual({
		element_1: "views",
		"element_1-text": "description",
	});
});
