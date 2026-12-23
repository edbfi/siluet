export const continuationNotice = (id: string) =>
	`Continues job ${id}. After Queue, Siluet checks whether ToAPIs still allows a follow-up. ToAPIs uses earlier conversation context even if you removed local copies. Earlier settings may carry over. This request may incur a new charge. How ToAPIs bills earlier turns is unknown.`;
