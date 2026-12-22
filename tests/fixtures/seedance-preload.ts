import { fixturePreload } from "./fixture-preload";
export const {
	bind: bindSeedancePreload,
	ready: seedancePreloadReady,
	send: fetchSeedanceFixture,
} = fixturePreload(Symbol.for("siluet.fixture.seedance"), "Seedance");
