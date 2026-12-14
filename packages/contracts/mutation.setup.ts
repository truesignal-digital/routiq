import fc from "fast-check";

/**
 * Mutation runs (stryker.config.json) judge each mutant by whether a test
 * fails. Property tests draw new inputs every run, so without a fixed seed the
 * same mutant could be killed one run and survive the next, and the score
 * would wobble across the break threshold. `pnpm test` keeps random seeds.
 */
fc.configureGlobal({ seed: 20_261_214, numRuns: 300 });
