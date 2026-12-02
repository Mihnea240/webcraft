import { ResourceBudgetExceededError, SlotAllocator } from "./types";

/**
 * O(1) single-slot free-list allocator for fixed-stride registries.
 */
export class FreeSlotAllocator implements SlotAllocator {
    private freeStack: number[] = [];
    public highWaterMark = 0;

    constructor(public readonly maxSlots: number = 65536) {}

    public get liveCount(): number {
        return this.highWaterMark - this.freeStack.length;
    }

    public alloc(count: number = 1): number {
        if (count !== 1) {
            throw new Error(`FreeSlotAllocator only supports single-slot allocations (got ${count}); use SlabAllocator for spans.`);
        }
        if (this.freeStack.length > 0) {
            return this.freeStack.pop()!;
        }
        if (this.highWaterMark >= this.maxSlots) {
            throw new ResourceBudgetExceededError(this.maxSlots, this.highWaterMark + 1);
        }
        return this.highWaterMark++;
    }

    public free(id: number, count: number = 1): void {
        if (count !== 1) {
            for (let i = 0; i < count; i++) {
                this.free(id + i, 1);
            }
            return;
        }
        if (id < 0 || id >= this.highWaterMark) return;
        if (id === this.highWaterMark - 1) {
            this.highWaterMark--;
            return;
        }
        this.freeStack.push(id);
    }

    public reset(): void {
        this.freeStack.length = 0;
        this.highWaterMark = 0;
    }
}
