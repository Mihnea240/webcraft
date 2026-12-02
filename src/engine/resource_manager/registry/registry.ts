import { AllocationSpan, FreeSlotAllocator, SlotAllocator } from "../allocators";
import {
    ArrayStorageUnit,
    BufferStorageUnit,
    StorageUnit,
    TypedArrayStorageUnit,
    VariableBufferStorageUnit,
} from "../storage";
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
        storage?: StorageUnit<E, M>,
        allocator?: SlotAllocator
    ) {
        this.storage = storage ?? descriptor.createStorage();
        this.allocator = allocator ?? descriptor.createAllocator();
        if (descriptor.reserveDefaultZero && this.allocator.highWaterMark === 0) {
            this.alloc(descriptor.createDefaultZero?.());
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
     * Extracts a 0-based `RegistryDelta` from this registry (used by isolated parsers/workers).
     */
    public extractDelta(
        mappings: Iterable<[string, number]>,
        startOffset: number = this.descriptor.reserveDefaultZero ? 1 : 0
    ): RegistryDelta {
        const end = this.storage.writePointer();
        const count = Math.max(0, end - startOffset);
        const rebasedMappings: [string, number][] = [];
        for (const [key, id] of mappings) {
            if (id >= startOffset) {
                rebasedMappings.push([key, id - startOffset]);
            }
        }

        if (this.storage instanceof BufferStorageUnit) {
            const stride = this.storage.elementStride;
            const buffer = count > 0
                ? this.storage.buffer.slice(startOffset * stride, (startOffset + count) * stride)
                : undefined;
            const metadata = this.storage.useMetadata && this.storage.metadataTable.length > startOffset
                ? this.storage.metadataTable.slice(startOffset, startOffset + count)
                : undefined;
            return { registryName: this.descriptor.name, count, buffer, metadata, mappings: rebasedMappings };
        }

        if (this.storage instanceof TypedArrayStorageUnit) {
            const bpe = this.storage.bytesPerElement;
            const buffer = count > 0
                ? this.storage.buffer.slice(startOffset * bpe, (startOffset + count) * bpe)
                : undefined;
            const metadata = this.storage.useMetadata && this.storage.metadataTable.length > startOffset
                ? this.storage.metadataTable.slice(startOffset, startOffset + count)
                : undefined;
            return { registryName: this.descriptor.name, count, buffer, metadata, mappings: rebasedMappings };
        }

        if (this.storage instanceof VariableBufferStorageUnit) {
            const bpe = this.storage.bytesPerElement;
            const buffer = count > 0
                ? this.storage.buffer.slice(startOffset * bpe, (startOffset + count) * bpe)
                : undefined;
            const metadata = this.storage.useMetadata && this.storage.metadataTable.length > startOffset
                ? this.storage.metadataTable.slice(startOffset, startOffset + count)
                : undefined;
            return { registryName: this.descriptor.name, count, buffer, metadata, mappings: rebasedMappings };
        }

        const arr = this.storage as ArrayStorageUnit<any, any>;
        const items = count > 0 ? arr.data.slice(startOffset, startOffset + count) : [];
        const metadata = arr.useMetadata && arr.metadata.length > startOffset
            ? arr.metadata.slice(startOffset, startOffset + count)
            : undefined;
        return { registryName: this.descriptor.name, count, items, metadata, mappings: rebasedMappings };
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

        let idMap: number[] | undefined;
        let baseId = 0;

        if (this.storage instanceof BufferStorageUnit) {
            const stride = this.storage.elementStride;
            const srcBytes = delta.buffer ? new Uint8Array(delta.buffer) : undefined;

            if (this.allocator instanceof FreeSlotAllocator) {
                idMap = new Array<number>(count);
                for (let i = 0; i < count; i++) {
                    const slot = this.allocator.alloc(1);
                    this.storage.ensureSlotCapacity(slot + 1);
                    if (slot >= this.storage.allocatedLength) this.storage.allocatedLength = slot + 1;
                    if (srcBytes) {
                        new Uint8Array(this.storage.buffer, slot * stride, stride)
                            .set(srcBytes.subarray(i * stride, (i + 1) * stride));
                    } else {
                        this.storage.clearSlot(slot);
                    }
                    if (this.storage.useMetadata && delta.metadata && delta.metadata[i] !== undefined) {
                        this.storage.setMeta(slot, delta.metadata[i] as M);
                    }
                    idMap[i] = slot;
                    pushMergedSpan(spans, slot, 1);
                }
                for (const s of spans) this.markRangeWritten(s.start, s.count);
            } else {
                baseId = this.allocSpan(count);
                if (baseId + count > this.storage.allocatedLength) this.storage.allocatedLength = baseId + count;
                if (srcBytes) {
                    new Uint8Array(this.storage.buffer, baseId * stride, count * stride)
                        .set(srcBytes.subarray(0, count * stride));
                }
                if (this.storage.useMetadata && delta.metadata) {
                    for (let i = 0; i < delta.metadata.length; i++) {
                        if (delta.metadata[i] !== undefined) {
                            this.storage.setMeta(baseId + i, delta.metadata[i] as M);
                        }
                    }
                }
                spans.push({ start: baseId, count });
                this.markRangeWritten(baseId, count);
            }
        } else if (this.storage instanceof TypedArrayStorageUnit) {
            const bpe = this.storage.bytesPerElement;
            const srcBytes = delta.buffer ? new Uint8Array(delta.buffer) : undefined;
            idMap = new Array<number>(count);
            for (let i = 0; i < count; i++) {
                const slot = this.allocator.alloc(1);
                this.storage.ensureSlotCapacity(slot + 1);
                if (slot >= this.storage.allocatedLength) this.storage.allocatedLength = slot + 1;
                if (srcBytes) {
                    new Uint8Array(this.storage.buffer, slot * bpe, bpe)
                        .set(srcBytes.subarray(i * bpe, (i + 1) * bpe));
                } else {
                    this.storage.clearSlot(slot);
                }
                if (this.storage.useMetadata && delta.metadata && delta.metadata[i] !== undefined) {
                    this.storage.setMeta(slot, delta.metadata[i] as M);
                }
                idMap[i] = slot;
                pushMergedSpan(spans, slot, 1);
            }
            for (const s of spans) this.markRangeWritten(s.start, s.count);
        } else if (this.storage instanceof VariableBufferStorageUnit) {
            const bpe = this.storage.bytesPerElement;
            baseId = this.allocSpan(count);
            if (baseId + count > this.storage.allocatedLength) this.storage.allocatedLength = baseId + count;
            if (delta.buffer && delta.buffer.byteLength > 0) {
                new Uint8Array(this.storage.buffer, baseId * bpe, count * bpe)
                    .set(new Uint8Array(delta.buffer, 0, count * bpe));
            }
            if (this.storage.useMetadata && delta.metadata) {
                for (let i = 0; i < delta.metadata.length; i++) {
                    if (delta.metadata[i] !== undefined) {
                        this.storage.setMeta(baseId + i, delta.metadata[i] as M);
                    }
                }
            }
            spans.push({ start: baseId, count });
            this.markRangeWritten(baseId, count);
        } else {
            const arr = this.storage as ArrayStorageUnit<any, any>;
            const items = delta.items ?? [];
            idMap = new Array<number>(items.length);
            for (let i = 0; i < items.length; i++) {
                const slot = this.allocator.alloc(1);
                const meta = arr.useMetadata && delta.metadata ? delta.metadata[i] : undefined;
                arr.writeAt(slot, items[i], meta);
                idMap[i] = slot;
                pushMergedSpan(spans, slot, 1);
            }
        }

        for (const [key, localOffset] of delta.mappings) {
            const physicalId = idMap ? idMap[localOffset] : baseId + localOffset;
            keyToId.set(key, physicalId);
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
        if (this.descriptor.reserveDefaultZero) {
            this.alloc(this.descriptor.createDefaultZero?.());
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
