import * as Constants from "../constants";
import { AtlasLayer, AtlasRegistry } from "../registry/atlasRegistry";
import { AtlasBuilder } from "@engine/utils/atlasBuilder";
import { BaseRegistryDelta } from "./baseDelta";

export interface AtlasLayerSnapshot {
    layerIndex: number;
    filledSpots: number;
    occupancy: Uint8Array;
    pointer?: { x: number; y: number };
    padding: number;
    mers: boolean;
}

export class AtlasDelta extends BaseRegistryDelta<string> {
    public readonly registryKey = "atlasLayers";
    public atlasBuffer?: ArrayBuffer;
    public layers: AtlasLayerSnapshot[] = [];

    constructor(
        sourceRegistry?: AtlasRegistry,
        builders?: { color: AtlasBuilder; mers?: AtlasBuilder },
        fromLayer: number = 0
    ) {
        super();
        if (sourceRegistry) {
            this.extractFrom(sourceRegistry, builders, fromLayer);
        }
    }

    private extractFrom(
        registry: AtlasRegistry,
        builders?: { color: AtlasBuilder; mers?: AtlasBuilder },
        fromLayer: number = 0
    ) {
        const [width, height] = Constants.ATLAS_DIMENSIONS;
        const layerSize = width * height * 4;
        const totalLayers = Math.max(1, Math.floor(registry.atlasBuffer.byteLength / layerSize));
        const deltaLayersCount = Math.max(0, totalLayers - fromLayer);

        this.startPointer = fromLayer;
        this.length = deltaLayersCount;

        // Pixel data: zero-copy reuse if whole buffer, slice only if partial
        if (deltaLayersCount > 0) {
            const byteOffset = fromLayer * layerSize;
            const byteLength = deltaLayersCount * layerSize;
            if (fromLayer === 0 && byteLength === registry.atlasBuffer.byteLength) {
                this.atlasBuffer = registry.atlasBuffer;
            } else {
                this.atlasBuffer = registry.atlasBuffer.slice(byteOffset, byteOffset + byteLength);
            }
        }

        // Capture layer occupancy & filled spots
        if (builders) {
            this.layers.push({
                layerIndex: fromLayer,
                filledSpots: 0,
                occupancy: builders.color.getOccupancy().slice(0),
                pointer: builders.color.getPointer(),
                padding: builders.color.padding,
                mers: false
            });
            if (builders.mers) {
                this.layers.push({
                    layerIndex: fromLayer + 1,
                    filledSpots: 0,
                    occupancy: builders.mers.getOccupancy().slice(0),
                    pointer: builders.mers.getPointer(),
                    padding: builders.mers.padding,
                    mers: true
                });
            }
        }
    }

    public override getTransferables(): ArrayBuffer[] {
        const result: ArrayBuffer[] = [];
        if (this.atlasBuffer && this.atlasBuffer.byteLength > 0) {
            result.push(this.atlasBuffer);
        }
        for (const layer of this.layers) {
            if (layer.occupancy && layer.occupancy.buffer instanceof ArrayBuffer) {
                result.push(layer.occupancy.buffer);
            }
        }
        return result;
    }

    public override apply(targetRegistry: AtlasRegistry): number {
        const [width, height] = Constants.ATLAS_DIMENSIONS;
        const layerSize = width * height * 4;
        const targetBaseLayer = targetRegistry.storage.writePointer();
        const targetByteOffset = targetBaseLayer * layerSize;

        if (this.atlasBuffer && this.atlasBuffer.byteLength > 0) {
            const incomingBytes = this.atlasBuffer.byteLength;
            const requiredBytes = targetByteOffset + incomingBytes;

            // Expand target atlas buffer capacity if needed
            if (targetRegistry.atlasBuffer.byteLength < requiredBytes) {
                let nextSize = Math.max(targetRegistry.atlasBuffer.byteLength * 2, requiredBytes);
                const newBuffer = new ArrayBuffer(nextSize);
                new Uint8Array(newBuffer).set(new Uint8Array(targetRegistry.atlasBuffer));
                targetRegistry.atlasBuffer = newBuffer;
            }

            // Append incoming layers at targetByteOffset (zero-copy placement)
            new Uint8Array(targetRegistry.atlasBuffer, targetByteOffset, incomingBytes)
                .set(new Uint8Array(this.atlasBuffer));
        }

        // Store layer metadata and occupancy in targetRegistry with rebased offsets
        for (const layer of this.layers) {
            targetRegistry.add({
                filledSpots: layer.filledSpots,
                mers: layer.mers,
                offset: targetBaseLayer + layer.layerIndex,
                padding: layer.padding,
                occupancy: layer.occupancy,
                pointer: layer.pointer
            });
        }

        return targetBaseLayer;
    }

    public override toCacheRecord(): any {
        return {
            type: "atlas",
            registryKey: this.registryKey,
            startPointer: this.startPointer,
            length: this.length,
            atlasBuffer: this.atlasBuffer,
            layers: this.layers
        };
    }

    public override fromCacheRecord(record: any): void {
        this.startPointer = record.startPointer;
        this.length = record.length;
        this.atlasBuffer = record.atlasBuffer;
        this.layers = record.layers;
    }
}

