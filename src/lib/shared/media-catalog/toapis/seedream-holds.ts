// The December 19 catalog and guides no longer name these IDs. Keep their
// exact contracts for claimed jobs. A redirect does not establish an alias.
const held = ["doubao-seedream-4-0", "doubao-seedream-4-5", "doubao-seedream-5-0-lite"];

export const isHeldSeedream = (model: string) => held.includes(model);
