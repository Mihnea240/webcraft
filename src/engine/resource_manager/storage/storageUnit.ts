export interface StorageUnit<ElementType, MetaType = void> {
    readonly useMetadata: boolean;

    /** Number of logically stored items in this storage unit. */
    readonly size: number;

    /** Number of items that fit before reallocation (undefined for variable-length storage). */
    readonly capacity?: number;

    // Get the main resource by its ID
    get(id: number): ElementType;
    // Set the main resource at the specified location (supports partial updates)
    set(id: number, value: Partial<ElementType> | ElementType): void;

    // Get the metadata associated with a resource by its ID
    getMeta(id: number): MetaType | undefined;
    // Set the metadata associated with a resource at the specified location
    setMeta(id: number, value: MetaType): void;

    // Get the current write pointer (length) for the storage unit
    writePointer(): number;

    // Add a new resource to the storage unit, returning its ID (supports partial elements)
    add(value?: Partial<ElementType> | ElementType, meta?: MetaType): number;

    /** Ensures backing capacity can hold at least `requiredCount` slots/elements. */
    ensureSlotCapacity(requiredCount: number): void;

    /** Zeroes/resets slot `id` and writes `value` and optional `meta` at `id`. */
    writeAt(id: number, value?: Partial<ElementType> | ElementType, meta?: MetaType): void;

    /** Clears slot `id` (zeroes binary bytes or clears array slot) and its metadata. */
    clearSlot(id: number): void;

    /** Resets logical length and metadata without reallocating backing buffers. */
    reset(): void;

    // Simple callback invoked when backing buffer is reallocated
    onResize?: (newBuffer: ArrayBuffer) => void;
}
