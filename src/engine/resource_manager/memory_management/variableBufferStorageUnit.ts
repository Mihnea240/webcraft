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
 * Dynamically handles element size, buffer resizing, and zero-copy worker transfers.
 */
export class VariableBufferStorageUnit<T extends TypedArray, MetaType> implements StorageUnit<T, MetaType> {
    public buffer: ArrayBuffer;
    public array: T;
    private readonly metadataTable: MetaType[] = [];
    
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

    public get(id: number): T | undefined {
        // Returns a view starting at the specified element index (byteOffset = id * bytesPerElement)
        return new this.ctor(this.buffer, id * this.bytesPerElement) as T;
    }

    public set(id: number, value: T) {
        this.array.set(value, id);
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

    /**
     * Appends a variable-length TypedArray packet, returning its start index offset
     */
    public add(value?: T, meta?: MetaType): number {
        if (value === undefined) {
            throw new Error("VariableBufferStorageUnit requires a value to determine length for allocation");
        }
        const id = this.allocatedLength; // Starting element index is the ID
        this.allocatedLength += value.length;
        this.size++;

        this.ensureCapacity(this.allocatedLength);

        // Fast memory copy (memcpy) into the contiguous array
        this.array.set(value, id);

        // Store metadata associated with the start of the block
        if (this.useMetadata && meta !== undefined) {
            this.setMeta(id, meta);
        }

        return id;
    }

    private resizeBuffer(newSize: number) {
        const newBuffer = new ArrayBuffer(newSize);
        new Uint8Array(newBuffer).set(new Uint8Array(this.buffer));
        this.buffer = newBuffer;
        this.array = new this.ctor(newBuffer);
        this.onResize?.(newBuffer);
    }


    public placeArrayAt(id: number, value: number[]) { 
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
