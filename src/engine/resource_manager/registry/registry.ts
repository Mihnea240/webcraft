import { AllocationSpan, SlotAllocator } from "../allocators";
import { StorageUnit } from "../storage";
import { GpuBufferHandler, RegistryDescriptor } from "./registryDescriptor";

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
        storage?: StorageUnit<E, M>,
        allocator?: SlotAllocator
    ) {
        this.storage = storage ?? descriptor.createStorage();
        this.allocator = allocator ?? descriptor.createAllocator();
        if (descriptor.reserveDefaultZero && this.allocator.highWaterMark === 0) {
            this.alloc();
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
        if (this.descriptor.reserveDefaultZero) {
            this.alloc();
        }
    }
}
