// Single time source so tests can fast-forward the order simulator.
let offsetMs = 0;
export const now = () => Date.now() + offsetMs;
export const advanceClock = (ms: number) => { offsetMs += ms; };
export const resetClock = () => { offsetMs = 0; };
