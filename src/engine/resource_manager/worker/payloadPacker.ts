import * as Constants from "../constants";
import { PackStorageIO, RegistryDeltaRecord } from "../io/packStorageIO";
import { AtlasRegistry } from "../registry/atlasRegistry";
import { ResourceRegistry } from "../registry/resourceRegistry";

export interface PackedWorkerDeltas {
    deltas: {
        blockTextures: RegistryDeltaRecord;
        atlasTiles: RegistryDeltaRecord;
        cubeGeometries: RegistryDeltaRecord;
        blockModels: RegistryDeltaRecord;
        atlasLayers: {
            record: RegistryDeltaRecord;
            atlasBuffer: ArrayBuffer;
        };
    };
    buffers: ArrayBuffer[];
}

export function packDeltas(registries: {
    blockTextures: ResourceRegistry<any, any, any, any>;
    atlasTiles: ResourceRegistry<any, any, any, any>;
    atlasLayers: AtlasRegistry;
    cubeGeometries: ResourceRegistry<any, any, any, any>;
    blockModels: ResourceRegistry<any, any, any, any>;
}): PackedWorkerDeltas {
    const blockTextures = PackStorageIO.extractRecord(registries.blockTextures);
    const atlasTiles = PackStorageIO.extractRecord(registries.atlasTiles);
    const cubeGeometries = PackStorageIO.extractRecord(registries.cubeGeometries);
    const blockModels = PackStorageIO.extractRecord(registries.blockModels);
    const atlasRecord = PackStorageIO.extractRecord(registries.atlasLayers);
    const atlasBuffer = registries.atlasLayers.atlasBuffer;

    const buffers: ArrayBuffer[] = [
        ...(blockTextures.slice.transferables ?? []),
        ...(atlasTiles.slice.transferables ?? []),
        ...(cubeGeometries.slice.transferables ?? []),
        ...(blockModels.slice.transferables ?? []),
    ];

    if (atlasBuffer && atlasBuffer.byteLength > 0) {
        buffers.push(atlasBuffer);
    }

    return {
        deltas: {
            blockTextures,
            atlasTiles,
            cubeGeometries,
            blockModels,
            atlasLayers: {
                record: atlasRecord,
                atlasBuffer
            }
        },
        buffers
    };
}

export function applyDeltas(
    registries: {
        blockTextures: ResourceRegistry<any, any, any, any>;
        atlasTiles: ResourceRegistry<any, any, any, any>;
        atlasLayers: AtlasRegistry;
        cubeGeometries: ResourceRegistry<any, any, any, any>;
        blockModels: ResourceRegistry<any, any, any, any>;
    },
    deltas: PackedWorkerDeltas["deltas"]
): void {
    PackStorageIO.applyRecord(registries.blockTextures, deltas.blockTextures);
    PackStorageIO.applyRecord(registries.atlasTiles, deltas.atlasTiles);
    PackStorageIO.applyRecord(registries.cubeGeometries, deltas.cubeGeometries);
    PackStorageIO.applyRecord(registries.blockModels, deltas.blockModels);

    // Apply Atlas layers + pixel buffer
    const targetAtlas = registries.atlasLayers;
    const [width, height] = Constants.ATLAS_DIMENSIONS;
    const layerSize = width * height * 4;
    const targetBaseLayer = targetAtlas.storage.writePointer();
    const targetByteOffset = targetBaseLayer * layerSize;

    const incomingBuffer = deltas.atlasLayers.atlasBuffer;
    if (incomingBuffer && incomingBuffer.byteLength > 0) {
        const incomingBytes = incomingBuffer.byteLength;
        const requiredBytes = targetByteOffset + incomingBytes;

        if (targetBaseLayer === 0 && targetAtlas.atlasBuffer.byteLength === incomingBytes) {
            targetAtlas.atlasBuffer = incomingBuffer;
        } else {
            if (targetAtlas.atlasBuffer.byteLength < requiredBytes) {
                const nextSize = Math.max(targetAtlas.atlasBuffer.byteLength * 2, requiredBytes);
                const newBuffer = new ArrayBuffer(nextSize);
                new Uint8Array(newBuffer).set(new Uint8Array(targetAtlas.atlasBuffer));
                targetAtlas.atlasBuffer = newBuffer;
            }
            new Uint8Array(targetAtlas.atlasBuffer, targetByteOffset, incomingBytes)
                .set(new Uint8Array(incomingBuffer));
        }
    }

    PackStorageIO.applyRecord(targetAtlas, deltas.atlasLayers.record);
}
