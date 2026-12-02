export interface AllocationSpan {
    start: number;
    count: number;
}

export class ResourceBudgetExceededError extends Error {
    constructor(
        public readonly limit: number,
        public readonly requested: number
    ) {
        super(`Resource budget exceeded: requested ${requested}, limit ${limit}`);
        this.name = "ResourceBudgetExceededError";
    }
}

export interface SlotAllocator {
    readonly maxSlots: number;
    readonly highWaterMark: number;
    readonly liveCount: number;

    alloc(count?: number): number;
    free(start: number, count?: number): void;
    reset(): void;
}
