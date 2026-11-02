import { ResourceRegistry } from "../registry/resourceRegistry";
import { BaseRegistryDelta } from "./baseDelta";

export class StandardRegistryDelta extends BaseRegistryDelta<string> {
    public readonly registryKey: string;
    public buffer?: ArrayBuffer;
    public arrayData?: any[];
    public metadata?: any[];

    constructor(
        registryKey: string,
        sourceRegistry?: ResourceRegistry<any, any>,
        fromPointer: number = 0
    ) {
        super();
        this.registryKey = registryKey;
        if (sourceRegistry) {
            this.startPointer = fromPointer;
            this.extractFrom(sourceRegistry, fromPointer);
        }
    }

    private extractFrom(registry: ResourceRegistry<any, any>, fromPointer: number) {
        const currentLength = registry.writePointer();
        this.length = Math.max(0, currentLength - fromPointer);

        // Mappings: store absolute IDs from source registry
        for (const [key, id] of registry.keyToIdMap.entries()) {
            if (id >= fromPointer) {
                this.mappings.push([key, id]);
            }
        }

        const storage = registry.storage;
        // Check if backed by BufferStorageUnit
        if ("buffer" in storage && (storage as any).buffer instanceof ArrayBuffer) {
            const bsu = storage as any;
            const elementStride = bsu.elementStride || 1;
            const byteOffset = fromPointer * elementStride;
            const byteLength = this.length * elementStride;
            if (byteLength > 0) {
                this.buffer = bsu.buffer.slice(byteOffset, byteOffset + byteLength);
            }
        } else if ("data" in storage && Array.isArray((storage as any).data)) {
            // Backed by ArrayStorageUnit
            this.arrayData = (storage as any).data.slice(fromPointer);
        }

        if ("metadata" in storage && Array.isArray((storage as any).metadata) && (storage as any).metadata.length > 0) {
            this.metadata = (storage as any).metadata.slice(fromPointer);
        }
    }

    public override getTransferables(): ArrayBuffer[] {
        return this.buffer && this.buffer.byteLength > 0 ? [this.buffer] : [];
    }

    public override apply(targetRegistry: ResourceRegistry<any, any>): number {
        const targetBase = targetRegistry.writePointer();
        const storage = targetRegistry.storage;

        if (this.buffer && this.buffer.byteLength > 0 && "buffer" in storage) {
            const bsu = storage as any;
            const elementStride = bsu.elementStride || 1;
            const requiredBytes = (targetBase + this.length) * elementStride;

            if (requiredBytes > bsu.buffer.byteLength) {
                let nextSize = bsu.buffer.byteLength * 2;
                while (nextSize < requiredBytes) {
                    nextSize *= 2;
                }
                bsu.resizeBuffer(nextSize);
            }

            new Uint8Array(bsu.buffer, targetBase * elementStride, this.length * elementStride)
                .set(new Uint8Array(this.buffer, 0, this.length * elementStride));
            bsu.allocatedLength += this.length;
        } else if (this.arrayData && this.arrayData.length > 0) {
            for (const item of this.arrayData) {
                targetRegistry.add(item);
            }
        }

        // Remap mappings deterministically using explicit startPointer
        for (const [key, sourceId] of this.mappings) {
            const localOffset = sourceId - this.startPointer;
            targetRegistry.keyToIdMap.set(key, targetBase + localOffset);
        }

        return targetBase;
    }

    public override toCacheRecord(): any {
        return {
            type: "standard",
            registryKey: this.registryKey,
            startPointer: this.startPointer,
            length: this.length,
            mappings: this.mappings,
            buffer: this.buffer,
            arrayData: this.arrayData,
            metadata: this.metadata
        };
    }

    public override fromCacheRecord(record: any): void {
        this.startPointer = record.startPointer;
        this.length = record.length;
        this.mappings = record.mappings;
        this.buffer = record.buffer;
        this.arrayData = record.arrayData;
        this.metadata = record.metadata;
    }
}

