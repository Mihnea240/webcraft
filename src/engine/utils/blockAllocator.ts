




export class BlockAllocator {
    occupency: Uint8Array;

    constructor(public chunkSize: number, public maxChunks: number) {
        this.occupency = new Uint8Array(maxChunks);
        this.occupency.fill(0);
    }

    /**
     * Attempts to allocate `size` contiguous chunks.
     * Returns the starting chunk index, or `undefined` if no contiguous run fits.
     */
    public tryAllocate(size: number): number | undefined {
        if (size <= 0) return 0;
        if (size > this.maxChunks) return undefined;

        let startIndex = -1;
        let count = 0;

        for (let i = 0; i < this.maxChunks; i++) {
            if (this.occupency[i] === 0) {
                if (startIndex === -1) {
                    startIndex = i;
                }
                count++;
                if (count === size) {
                    for (let j = startIndex; j < startIndex + size; j++) {
                        this.occupency[j] = 1;
                    }
                    return startIndex;
                }
            } else {
                startIndex = -1;
                count = 0;
            }
        }

        return undefined;
    }

    allocate(size: number): number {
        const start = this.tryAllocate(size);
        if (start === undefined) {
            throw new Error("Slab allocator out of memory");
        }
        return start;
    }

    free(startIndex: number, size: number): void {
        if (size <= 0) return;
        if (startIndex < 0 || startIndex + size > this.maxChunks) {
            throw new Error("Slab allocator free out of bounds");
        }
        for (let i = startIndex; i < startIndex + size; i++) {
            this.occupency[i] = 0;
        }
    }
}