export const smokeQueue = "foundation-smoke";
export const smokeJob = "ping";

export type SmokeData = Record<string, never>;
export type SmokeResult = { jobId: string; processed: true };
