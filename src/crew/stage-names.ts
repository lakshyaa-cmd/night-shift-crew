export const STAGES = ["scout", "test", "sabotage", "fix", "gate", "timeMachine", "report"] as const;
export type Stage = (typeof STAGES)[number];
