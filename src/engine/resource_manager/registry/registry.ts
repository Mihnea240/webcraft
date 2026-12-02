import { AllocationSpan, FreeSlotAllocator, SlotAllocator } from "../allocators";
import { StorageUnit } from "../storage";
import { PackSlice } from "./packSlice";
import { GpuBufferHandler, RegistryDelta, RegistryDescriptor } from "./registryDescriptor";

/**
 * Pure registry container pairing a StorageUnit, SlotAllocator, and optional GpuBufferHandler.
 * Pack ownership (`PackSlice`) lives in companion arrays on AssetContext, and world-resolved
 * symbol maps live in companion arrays on WorldRegistryContext.
 */
export class Registry<E = any, M = void> {
    public readonly storage: StorageUnit<E, M>;
    public readonly allocator: SlotAllocator;
    public gpuHandler?: GpuBufferHandler;

    constructor(
        public readonly descriptor: RegistryDescriptor<E, M>,
        private readonly runInit: boolean = true,
        storage?: StorageUnit<E, M>,
        allocator?: SlotAllocator
    ) {
        this.storage = storage ?? descriptor.createStorage();
        this.allocator = allocator ?? descriptor.createAllocator();
        if (this.runInit) {
            descriptor.onInit?.(this);
        }
    }

    public attachGpuHandler(handler: GpuBufferHandler): void {
        this.gpuHandler = handler;
        this.storage.onResize = (newBuffer) => handler.onResize(newBuffer);

        const maybeBuffer = (this.storage as { buffer?: ArrayBuffer }).buffer;
        if (maybeBuffer) {
            handler.onResize(maybeBuffer);
        }
    }

    public alloc(value?: Partial<E> | E, meta?: M): number {
        const id = this.allocator.alloc(1);
        this.storage.writeAt(id, value, meta);
        this.gpuHandler?.onWrite(id, 1);
        return id;
    }

    public allocSpan(count: number): number {
        const start = this.allocator.alloc(count);
        this.storage.ensureSlotCapacity(start + count);
        return start;
    }

    public writeAt(id: number, value?: Partial<E> | E, meta?: M): void {
        this.storage.writeAt(id, value, meta);
        this.gpuHandler?.onWrite(id, 1);
    }

    public markRangeWritten(startSlot: number, count: number): void {
        if (count > 0) {
            this.gpuHandler?.onWrite(startSlot, count);
        }
    }

    /**
     * Zero-copy 0-based slice descriptor over this registry's written entries (transferred out of workers).
     */
    public extractDelta(mappings: Iterable<[string, number]>): RegistryDelta {
        const count = this.storage.writePointer();
        return {
            registryName: this.descriptor.name,
            ...this.storage.extractSlice(0, count),
            mappings: Array.from(mappings),
        };
    }

    /**
     * Appends a 0-based `RegistryDelta` into this registry using its allocator,
     * returning the resulting `PackSlice` (`spans` + rebased `keyToId`).
     */
    public appendDelta(delta: RegistryDelta): PackSlice {
        const count = delta.count;
        const spans: AllocationSpan[] = [];
        const keyToId = new Map<string, number>();
        if (count <= 0) {
            return { spans, keyToId };
        }

        if (this.allocator instanceof FreeSlotAllocator) {
            const idMap = new Array<number>(count);
            for (let i = 0; i < count; i++) {
                const slot = this.allocator.alloc(1);
                this.storage.copyFromSlice(slot, delta as any, i, 1);
                idMap[i] = slot;
                pushMergedSpan(spans, slot, 1);
            }
            for (const s of spans) this.markRangeWritten(s.start, s.count);
            for (const [key, localOffset] of delta.mappings) {
                keyToId.set(key, idMap[localOffset]);
            }
        } else {
            const baseId = this.allocSpan(count);
            this.storage.copyFromSlice(baseId, delta as any, 0, count);
            spans.push({ start: baseId, count });
            this.markRangeWritten(baseId, count);
            for (const [key, localOffset] of delta.mappings) {
                keyToId.set(key, baseId + localOffset);
            }
        }

        return { spans, keyToId };
    }

    public freeSpans(spans: readonly AllocationSpan[]): void {
        for (const span of spans) {
            for (let i = 0; i < span.count; i++) {
                this.storage.clearSlot(span.start + i);
            }
            this.allocator.free(span.start, span.count);
        }
    }

    public reset(): void {
        this.allocator.reset();
        this.storage.reset();
        if (this.runInit) {
            this.descriptor.onInit?.(this);
        }
    }
}

function pushMergedSpan(spans: AllocationSpan[], start: number, count: number): void {
    const last = spans[spans.length - 1];
    if (last && last.start + last.count === start) {
        last.count += count;
    } else {
        spans.push({ start, count });
    }
}
