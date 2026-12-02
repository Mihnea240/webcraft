import { DataViewPacker, InferCPUType, Struct } from "bitpacker";
import { StorageSlice, StorageUnit } from "./storageUnit";

export type NumericTypedArray =
    | Int8Array
    | Uint8Array
    | Uint8ClampedArray
    | Int16Array
    | Uint16Array
    | Int32Array
    | Uint32Array
    | Float32Array
    | Float64Array;

/**
 * Fixed-stride StorageUnit backed by a single TypedArray (`Uint8Array`, `Uint16Array`, etc.).
 * When given an optional `bitpacker` `Struct`, uses a single 4-byte scratch buffer + `DataViewPacker`
 * so sub-32-bit structs (1 B / 2 B) keep full typed bitfield ergonomics without 32-bit storage padding.
 */
export class TypedArrayStorageUnit<
    T extends NumericTypedArray,
    TSchema extends Struct<any> | undefined = undefined,
    MetaType = void
> implements StorageUnit<TSchema extends Struct<any> ? InferCPUType<TSchema> : number, MetaType> {
    public buffer: ArrayBuffer;
    public array: T;
    public readonly metadataTable: MetaType[] = [];

    public allocatedLength = 0;
    public readonly bytesPerElement: number;

    private readonly scratchBuffer?: ArrayBuffer;
    private readonly scratchArray?: T;
    private readonly packer?: DataViewPacker<NonNullable<TSchema>>;

    public onResize?: (newBuffer: ArrayBuffer) => void;

    constructor(
        private readonly ctor: { new (buffer: ArrayBuffer, byteOffset?: number, length?: number): T; BYTES_PER_ELEMENT: number },
        initialCapacity: number = 256,
        public readonly useMetadata: boolean = false,
        schema?: TSchema
    ) {
        this.bytesPerElement = ctor.BYTES_PER_ELEMENT;
        this.buffer = new ArrayBuffer(initialCapacity * this.bytesPerElement);
        this.array = new ctor(this.buffer);

        if (schema) {
            // Single reusable 4-byte (or schema.stride) scratch buffer for bitpacker interpretation
            const scratchBytes = Math.max(4, schema.stride);
            this.scratchBuffer = new ArrayBuffer(scratchBytes);
            this.scratchArray = new ctor(this.scratchBuffer);
            this.packer = new DataViewPacker(schema as NonNullable<TSchema>, false);
            this.packer.setBuffer(this.scratchBuffer);
            this.packer.byteOffset = 0;
        }
    }

    public get size(): number {
        return this.allocatedLength;
    }

    public get capacity(): number {
        return this.array.length;
    }

    public get(id: number): any {
        if (this.packer && this.scratchArray) {
            this.scratchArray.fill(0);
            this.scratchArray[0] = this.array[id];
            this.packer.byteOffset = 0;
            return this.packer.view;
        }
        return this.array[id];
    }

    public set(id: number, value: any): void {
        if (this.packer && this.scratchArray) {
            this.scratchArray.fill(0);
            this.scratchArray[0] = this.array[id];
            this.packer.byteOffset = 0;
            Object.assign(this.packer.view, value);
            this.array[id] = this.scratchArray[0];
            return;
        }
        this.array[id] = value as number;
    }

    public getMeta(id: number): MetaType | undefined {
        return this.useMetadata ? this.metadataTable[id] : undefined;
    }

    public setMeta(id: number, value: MetaType): void {
        if (this.useMetadata) {
            this.metadataTable[id] = value;
        }
    }

    public writePointer(): number {
        return this.allocatedLength;
    }

    public ensureSlotCapacity(requiredCount: number): void {
        if (requiredCount <= this.array.length) return;
        let nextCount = Math.max(16, this.array.length * 2);
        while (nextCount < requiredCount) {
            nextCount *= 2;
        }
        this.resizeBuffer(nextCount * this.bytesPerElement);
    }

    public writeAt(id: number, value?: any, meta?: MetaType): void {
        this.ensureSlotCapacity(id + 1);
        if (id >= this.allocatedLength) {
            this.allocatedLength = id + 1;
        }

        if (this.packer && this.scratchArray) {
            this.scratchArray.fill(0);
            if (value !== undefined) {
                this.packer.byteOffset = 0;
                Object.assign(this.packer.view, value);
            }
            this.array[id] = this.scratchArray[0];
        } else {
            this.array[id] = (value as number) ?? 0;
        }

        if (this.useMetadata) {
            this.metadataTable[id] = meta as MetaType;
        }
    }

    public clearSlot(id: number): void {
        if (id < 0 || id >= this.array.length) return;
        this.array[id] = 0;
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
        const bpe = this.bytesPerElement;
        const metadata = this.useMetadata && this.metadataTable.length > start
            ? this.metadataTable.slice(start, start + count)
            : undefined;
        return {
            count,
            buffer: count > 0 ? this.buffer : undefined,
            byteOffset: start * bpe,
            byteLength: count * bpe,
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
        const bpe = this.bytesPerElement;
        this.ensureSlotCapacity(destStart + count);
        if (destStart + count > this.allocatedLength) {
            this.allocatedLength = destStart + count;
        }

        if (slice.buffer) {
            const srcByteOffset = (slice.byteOffset ?? 0) + srcStart * bpe;
            new Uint8Array(this.buffer, destStart * bpe, count * bpe)
                .set(new Uint8Array(slice.buffer, srcByteOffset, count * bpe));
        } else {
            new Uint8Array(this.buffer, destStart * bpe, count * bpe).fill(0);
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

    public add(value?: any, meta?: MetaType): number {
        const id = this.allocatedLength;
        this.writeAt(id, value, meta);
        return id;
    }

    private resizeBuffer(newByteLength: number): void {
        const newBuffer = new ArrayBuffer(newByteLength);
        new Uint8Array(newBuffer).set(new Uint8Array(this.buffer));
        this.buffer = newBuffer;
        this.array = new this.ctor(newBuffer);
        this.onResize?.(newBuffer);
    }
}
