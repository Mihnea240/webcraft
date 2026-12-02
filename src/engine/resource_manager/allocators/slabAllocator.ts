import { AllocationSpan, ResourceBudgetExceededError, SlotAllocator } from "./types";

/**
 * Simple contiguous span allocator backed by a sorted, coalesced free list.
 * Supports an optional `boundary` (e.g. 128 rows per atlas layer) so an allocation
 * never crosses a multiple of `boundary`.
 */
export class SlabAllocator implements SlotAllocator {
    private freeList: AllocationSpan[] = [];
    public highWaterMark = 0;
    private freeSlotTotal = 0;

    constructor(
        public readonly maxSlots: number = 65536,
        public readonly boundary?: number
    ) {}

    public get liveCount(): number {
        return this.highWaterMark - this.freeSlotTotal;
    }

    public alloc(count: number = 1): number {
        if (count <= 0) {
            throw new Error(`Invalid span count: ${count}`);
        }
        if (this.boundary && count > this.boundary) {
            throw new Error(`Requested span ${count} exceeds boundary ${this.boundary}`);
        }

        // First-fit scan over coalesced free spans
        for (let i = 0; i < this.freeList.length; i++) {
            const span = this.freeList[i];
            const alignedStart = this.alignStart(span.start, count);
            const padding = alignedStart - span.start;
            if (span.count < padding + count) continue;

            const trailing = span.count - padding - count;
            if (padding === 0 && trailing === 0) {
                this.freeList.splice(i, 1);
            } else if (padding === 0) {
                span.start += count;
                span.count = trailing;
            } else if (trailing === 0) {
                span.count = padding;
            } else {
                span.count = padding;
                this.freeList.splice(i + 1, 0, { start: alignedStart + count, count: trailing });
            }

            this.freeSlotTotal -= count;
            return alignedStart;
        }

        // Append at tail, respecting boundary if set
        const start = this.alignStart(this.highWaterMark, count);
        if (start + count > this.maxSlots) {
            throw new ResourceBudgetExceededError(this.maxSlots, start + count);
        }

        // Record any skipped padding before boundary as a free gap for smaller allocations
        if (start > this.highWaterMark) {
            this.insertFreeSpan(this.highWaterMark, start - this.highWaterMark);
        }

        this.highWaterMark = start + count;
        return start;
    }

    public free(start: number, count: number = 1): void {
        if (count <= 0 || start < 0) return;
        this.insertFreeSpan(start, count);

        // Trim trailing free span back into highWaterMark
        const last = this.freeList[this.freeList.length - 1];
        if (last && last.start + last.count === this.highWaterMark) {
            this.highWaterMark = last.start;
            this.freeSlotTotal -= last.count;
            this.freeList.pop();
        }
    }

    public reset(): void {
        this.freeList.length = 0;
        this.highWaterMark = 0;
        this.freeSlotTotal = 0;
    }

    private alignStart(pos: number, count: number): number {
        if (!this.boundary) return pos;
        const offsetInBlock = pos % this.boundary;
        if (offsetInBlock + count <= this.boundary) return pos;
        return pos + (this.boundary - offsetInBlock);
    }

    private insertFreeSpan(start: number, count: number): void {
        this.freeSlotTotal += count;
        let idx = 0;
        while (idx < this.freeList.length && this.freeList[idx].start < start) {
            idx++;
        }

        const prev = idx > 0 ? this.freeList[idx - 1] : undefined;
        const next = idx < this.freeList.length ? this.freeList[idx] : undefined;
        const mergePrev = prev !== undefined && prev.start + prev.count === start;
        const mergeNext = next !== undefined && start + count === next.start;

        if (mergePrev && mergeNext) {
            prev.count += count + next.count;
            this.freeList.splice(idx, 1);
        } else if (mergePrev) {
            prev.count += count;
        } else if (mergeNext) {
            next.start = start;
            next.count += count;
        } else {
            this.freeList.splice(idx, 0, { start, count });
        }
    }
}
