import { StorageUnit } from "./storageUnit";

type TypedArray =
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
 * A generic, variable-length StorageUnit backed by any TypedArray constructor.
 * Stores entries in `length | elements` format and indexes directly into `this.array`
 * without allocating TypedArray view objects on read.
 */
export class VariableBufferStorageUnit<T extends TypedArray, MetaType = void> implements StorageUnit<number, MetaType> {
    public buffer: ArrayBuffer;
    public array: T;
    public readonly metadataTable: MetaType[] = [];

    public allocatedLength = 0; // Number of elements allocated in the array
    public size = 0; // Number of logically stored items
    public readonly capacity = undefined;
    public bytesPerElement: number;

    /** Simple callback invoked when backing ArrayBuffer doubles/reallocates */
    public onResize?: (newBuffer: ArrayBuffer) => void;

    constructor(
        private ctor: { new (buffer: ArrayBuffer, byteOffset?: number, length?: number): T },
        initialElements: number = 4096,
        public useMetadata: boolean = true
    ) {
        this.bytesPerElement = (ctor as any).BYTES_PER_ELEMENT || 1;
        this.buffer = new ArrayBuffer(initialElements * this.bytesPerElement);
        this.array = new ctor(this.buffer);
    }

    public ensureCapacity(requiredElements: number): void {
        const requiredBytes = requiredElements * this.bytesPerElement;
        if (requiredBytes > this.buffer.byteLength) {
            let nextSize = this.buffer.byteLength * 2;
            while (nextSize < requiredBytes) {
                nextSize *= 2;
            }
            this.resizeBuffer(nextSize);
        }
    }

    /**
     * Returns the value at the specified index in the backing TypedArray.
     * At an entry's base ID, `get(id)` is the length prefix and `get(id + 1 + i)` is element `i`.
     */
    public get(id: number): number {
        return this.array[id];
    }

    /**
     * Sets a single numeric value or copies an array of values starting at `id`.
     */
    public set(id: number, value: number | ArrayLike<number>): void {
        if (typeof value === "number") {
            this.array[id] = value;
        } else {
            this.array.set(value, id);
        }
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

    /**
     * Allocates and stores a variable-length entry in `length | elements` format,
     * accepting either an element count (`number`) or an array (`ArrayLike<number>`).
     * Returns the starting word offset (`id`).
     */
    public add(valueOrCount?: number | ArrayLike<number>, meta?: MetaType): number {
        if (valueOrCount === undefined) {
            throw new Error("VariableBufferStorageUnit requires an element count or array to determine length for allocation");
        }

        const id = this.allocatedLength;
        const count = typeof valueOrCount === "number" ? valueOrCount : valueOrCount.length;

        this.allocatedLength += 1 + count;
        this.size++;

        this.ensureCapacity(this.allocatedLength);

        this.array[id] = count;
        if (typeof valueOrCount === "number") {
            this.array.fill(0, id + 1, id + 1 + count);
        } else if (count > 0) {
            this.array.set(valueOrCount, id + 1);
        }

        if (this.useMetadata && meta !== undefined) {
            this.setMeta(id, meta);
        }

        return id;
    }

    private resizeBuffer(newSize: number): void {
        const newBuffer = new ArrayBuffer(newSize);
        new Uint8Array(newBuffer).set(new Uint8Array(this.buffer));
        this.buffer = newBuffer;
        this.array = new this.ctor(newBuffer);
        this.onResize?.(newBuffer);
    }

    public placeArrayAt(id: number, value: ArrayLike<number>): void {
        const requiredElements = id + 1 + value.length;
        this.ensureCapacity(requiredElements);
        if (requiredElements > this.allocatedLength) {
            this.allocatedLength = requiredElements;
        }
        this.size++;
        this.array[id] = value.length;
        this.array.set(value, id + 1);
    }
}
