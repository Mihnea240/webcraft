import { AtlasTileRegistry } from "../registry/atlasTileRegistry";
import { BaseRegistryDelta } from "./baseDelta";

export class AtlasTileDelta extends BaseRegistryDelta<string> {
    public readonly registryKey = "atlasTiles";
    public tileBuffer?: ArrayBuffer;
    public variationBuffer?: ArrayBuffer;
    public variationStartPointer: number = 0;
    public variationLength: number = 0;

    constructor(sourceRegistry?: AtlasTileRegistry, fromPointer: number = 0) {
        super();
        if (sourceRegistry) {
            this.extractFrom(sourceRegistry, fromPointer);
        }
    }

    private extractFrom(registry: AtlasTileRegistry, fromPointer: number) {
        this.startPointer = fromPointer;
        const currentLength = registry.storage.writePointer();
        this.length = Math.max(0, currentLength - fromPointer);

        // Mappings
        for (const [key, id] of registry.keyToIdMap.entries()) {
            if (id >= fromPointer) {
                this.mappings.push([key, id]);
            }
        }

        // Tile buffer (Uint16Array, 2 bytes per element)
        const bytesPerElement = 2;
        const tileByteOffset = fromPointer * bytesPerElement;
        const tileByteLength = this.length * bytesPerElement;
        if (tileByteLength > 0) {
            this.tileBuffer = (registry.storage as any).buffer.slice(tileByteOffset, tileByteOffset + tileByteLength);
        }

        // Variation buffer
        this.variationStartPointer = 0;
        this.variationLength = registry.variationWritePointer;
        const varByteLength = this.variationLength * bytesPerElement;
        if (varByteLength > 0) {
            this.variationBuffer = (registry.variationStorage as any).buffer.slice(0, varByteLength);
        }
    }

    public override getTransferables(): ArrayBuffer[] {
        const result: ArrayBuffer[] = [];
        if (this.tileBuffer && this.tileBuffer.byteLength > 0) {
            result.push(this.tileBuffer);
        }
        if (this.variationBuffer && this.variationBuffer.byteLength > 0) {
            result.push(this.variationBuffer);
        }
        return result;
    }

    public override apply(targetRegistry: AtlasTileRegistry): number {
        const targetBaseTile = targetRegistry.storage.writePointer();
        const targetBaseVar = targetRegistry.variationWritePointer;

        // 1. Append variation buffer to targetRegistry.variationStorage
        if (this.variationBuffer && this.variationLength > 0) {
            const vbs = targetRegistry.variationStorage as any;
            vbs.ensureCapacity(targetBaseVar + this.variationLength);
            const varView = new Uint16Array(this.variationBuffer, 0, this.variationLength);
            vbs.array.set(varView, targetBaseVar);
            targetRegistry.variationWritePointer = targetBaseVar + this.variationLength;
        }

        // 2. Append tile buffer to targetRegistry.storage
        if (this.tileBuffer && this.length > 0) {
            const ts = targetRegistry.storage as any;
            ts.ensureCapacity(targetBaseTile + this.length);
            const tileView = new Uint16Array(this.tileBuffer, 0, this.length);
            ts.array.set(tileView, targetBaseTile);
            ts.allocatedLength += this.length;
        }

        // 3. Remap mappings deterministically
        for (const [key, sourceId] of this.mappings) {
            const localOffset = sourceId - this.startPointer;
            targetRegistry.keyToIdMap.set(key, targetBaseTile + localOffset);
        }

        // 4. Shift negative variation pointers in the newly appended tile variant slice
        if (targetBaseVar > 0 && this.length > 0) {
            for (let i = targetBaseTile; i < targetBaseTile + this.length; i++) {
                const variants = targetRegistry.storage.get(i);
                if (variants) {
                    for (let v = 0; v < variants.length; v++) {
                        const raw = variants[v];
                        const signed = (raw << 16) >> 16;
                        if (signed < 0) {
                            const localVarOffset = -signed;
                            const newOffset = localVarOffset + targetBaseVar;
                            variants[v] = (-newOffset) & 0xffff;
                        }
                    }
                }
            }
        }

        return targetBaseTile;
    }

    public override toCacheRecord(): any {
        return {
            type: "atlasTile",
            registryKey: this.registryKey,
            startPointer: this.startPointer,
            length: this.length,
            mappings: this.mappings,
            tileBuffer: this.tileBuffer,
            variationBuffer: this.variationBuffer,
            variationStartPointer: this.variationStartPointer,
            variationLength: this.variationLength
        };
    }

    public override fromCacheRecord(record: any): void {
        this.startPointer = record.startPointer;
        this.length = record.length;
        this.mappings = record.mappings;
        this.tileBuffer = record.tileBuffer;
        this.variationBuffer = record.variationBuffer;
        this.variationStartPointer = record.variationStartPointer;
        this.variationLength = record.variationLength;
    }
}

