import { DataViewPacker, Struct } from "bitpacker";
import { StorageSlice, StorageUnit } from "./storageUnit";

export class BufferStorageUnit<TSchema extends Struct<any>, MetaType = void> implements StorageUnit<any, MetaType> {
    private _buffer: ArrayBuffer;
    private packer: DataViewPacker<TSchema>;
    public readonly metadataTable: MetaType[] = [];

    public allocatedLength = 0;
    public readonly elementStride: number;

    /** Simple callback invoked when backing ArrayBuffer doubles/reallocates */
    public onResize?: (newBuffer: ArrayBuffer) => void;

    constructor(schema: TSchema, initialSize: number = 4096, public useMetadata: boolean = true) {
        this.elementStride = schema.stride;
        this._buffer = new ArrayBuffer(initialSize * this.elementStride);
        this.packer = new DataViewPacker(schema, false);
        this.packer.setBuffer(this._buffer);
    }

    get buffer() {
        return this._buffer;
    }

    /** Number of logically stored items */
    public get size(): number {
        return this.allocatedLength;
    }

    /** Number of items that fit before reallocation */
    public get capacity(): number {
        return Math.floor(this._buffer.byteLength / this.elementStride);
    }

    public get(id: number) {
        this.packer.byteOffset = id * this.elementStride;
        return this.packer.view;
    }

    public set(id: number, value: Partial<any>) {
        const view = this.get(id);
        if (view) {
            Object.assign(view, value);
        }
    }

    public getMeta(id: number): MetaType | undefined {
        return this.useMetadata ? this.metadataTable[id] : undefined;
    }

    public setMeta(id: number, value: MetaType) {
        if (this.useMetadata) {
            this.metadataTable[id] = value;
        }
    }

    public writePointer(): number {
        return this.allocatedLength;
    }

    public ensureSlotCapacity(requiredCount: number): void {
        const requiredBytes = requiredCount * this.elementStride;
        if (requiredBytes > this._buffer.byteLength) {
            let nextSize = Math.max(this.elementStride, this._buffer.byteLength * 2);
            while (nextSize < requiredBytes) {
                nextSize *= 2;
            }
            this.resizeBuffer(nextSize);
        }
    }

    public writeAt(id: number, value?: Partial<any>, meta?: MetaType): void {
        this.ensureSlotCapacity(id + 1);
        if (id >= this.allocatedLength) {
            this.allocatedLength = id + 1;
        }

        // Zero out the target slot first so recycled slots never retain stale bits
        const byteOffset = id * this.elementStride;
        new Uint8Array(this._buffer, byteOffset, this.elementStride).fill(0);

        if (value !== undefined) {
            this.packer.byteOffset = byteOffset;
            Object.assign(this.packer.view, value);
        }

        if (this.useMetadata) {
            this.metadataTable[id] = meta as MetaType;
        }
    }

    public clearSlot(id: number): void {
        if (id < 0 || id >= this.capacity) return;
        const byteOffset = id * this.elementStride;
        new Uint8Array(this._buffer, byteOffset, this.elementStride).fill(0);
        if (this.useMetadata && id < this.metadataTable.length) {
            this.metadataTable[id] = undefined as unknown as MetaType;
        }
    }

    public reset(): void {
        this.allocatedLength = 0;
        if (this.useMetadata) {
            this.metadataTable.length = 0;
        }
    }

    public extractSlice(start: number, count: number): StorageSlice<MetaType> {
        const stride = this.elementStride;
        const metadata = this.useMetadata && this.metadataTable.length > start
            ? this.metadataTable.slice(start, start + count)
            : undefined;
        return {
            count,
            buffer: count > 0 ? this._buffer : undefined,
            byteOffset: start * stride,
            byteLength: count * stride,
            metadata,
        };
    }

    public copyFromSlice(
        destStart: number,
        slice: StorageSlice<MetaType>,
        srcStart: number = 0,
        count: number = slice.count
    ): void {
        if (count <= 0) return;
        const stride = this.elementStride;
        this.ensureSlotCapacity(destStart + count);
        if (destStart + count > this.allocatedLength) {
            this.allocatedLength = destStart + count;
        }

        if (slice.buffer) {
            const srcByteOffset = (slice.byteOffset ?? 0) + srcStart * stride;
            new Uint8Array(this._buffer, destStart * stride, count * stride)
                .set(new Uint8Array(slice.buffer, srcByteOffset, count * stride));
        } else {
            new Uint8Array(this._buffer, destStart * stride, count * stride).fill(0);
        }

        if (this.useMetadata && slice.metadata) {
            for (let i = 0; i < count; i++) {
                const meta = slice.metadata[srcStart + i];
                if (meta !== undefined) {
                    this.metadataTable[destStart + i] = meta;
                }
            }
        }
    }

    public add(value?: Partial<any>, meta?: MetaType): number {
        const id = this.allocatedLength;
        this.writeAt(id, value, meta);
        return id;
    }

    /** Copies the struct data and metadata from fromId to toId */
    public copySlot(fromId: number, toId: number): void {
        const destOffset = toId * this.elementStride;
        const srcOffset = fromId * this.elementStride;

        new Uint8Array(this._buffer, destOffset, this.elementStride).set(
            new Uint8Array(this._buffer, srcOffset, this.elementStride)
        );

        if (this.useMetadata) {
            this.metadataTable[toId] = this.metadataTable[fromId];
        }
    }

    /** Pops the last allocated slot */
    public popSlot(): void {
        if (this.allocatedLength <= 0) return;
        if (this.useMetadata) {
            this.metadataTable.pop();
        }
        this.allocatedLength--;
    }

    /** Swaps the last item into the given id and pops the last slot */
    public swapAndPop(id: number): void {
        if (id < 0 || id >= this.allocatedLength) return;
        const lastId = this.allocatedLength - 1;
        if (id < lastId) {
            this.copySlot(lastId, id);
        }
        this.popSlot();
    }

    public get stride(): number {
        return this.elementStride;
    }

    public resizeBuffer(newSize: number) {
        const newBuffer = new ArrayBuffer(newSize);
        new Uint8Array(newBuffer).set(new Uint8Array(this._buffer));
        this._buffer = newBuffer;
        this.packer.setBuffer(newBuffer);
        this.onResize?.(newBuffer);
    }
}
