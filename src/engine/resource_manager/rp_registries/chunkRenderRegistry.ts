import { InferCPUType } from "bitpacker";
import { BufferStorageUnit } from "../storage/bufferStorageUnit";
import { ResourceRegistry } from "../storage/resourceRegistry";

import { Chunk } from "@engine/chunk";
import { ChunkDataStruct } from "@engine/resource_manager/packing_schemas/rp";
import { BlockAllocator } from "@engine/utils/blockAllocator";
import * as Three from "three/webgpu";

import * as Constants from "../constants";

export type ChunkDescriptor = InferCPUType<typeof ChunkDataStruct>;

export interface ChunkMeshMetadata {
    /** Starting index in the GPU Quad Megabuffer */
    quadOffset: number;
    /** Number of active quads to draw */
    quadCount: number;
    chunk: Chunk;
    mesh?: Three.Mesh;
    geometry?: Three.BufferGeometry;
}

/**
 * World-scoped registry holding subchunk spatial GPU data (world positions, biomes)
 * and managing quad buffer slab allocations.
 */
export class ChunkRenderRegistry extends ResourceRegistry<ChunkDescriptor, ChunkMeshMetadata, number> {
    public static override readonly registryName = "chunkRender";
    declare public readonly storage: BufferStorageUnit<typeof ChunkDataStruct, ChunkMeshMetadata>;

    public blockAllocator = new BlockAllocator(
        Constants.QUAD_BUFFER_BLOCK_SIZE,
        Constants.INITIAL_QUAD_BUFFER_SIZE / Constants.QUAD_BUFFER_BLOCK_SIZE
    );

    createStorageUnit(): BufferStorageUnit<typeof ChunkDataStruct, ChunkMeshMetadata> {
        return new BufferStorageUnit(
            ChunkDataStruct,
            Constants.INITIAL_CHUNK_BUFFER_SIZE / 4, // 4096 chunks
            true
        );
    }

    /**
     * Registers a subchunk's world position and biome into the GPU buffer and spatial map.
     */
    public registerChunk(chunk: Chunk, quadCount: number = 0) {
        const spatialKey = chunk.getHash();
        const [cx, cy, cz] = chunk.worldPosition;
        let chunkId = this.keyToId(spatialKey);

        // TODO: Add more complex data in the future
        const chunkData = {
            x: cx,
            y: cy,
            z: cz,
        };

        if (chunkId === undefined) {
            const size = Math.ceil(quadCount / Constants.QUAD_BUFFER_BLOCK_SIZE);
            const blockStart = size > 0 ? this.blockAllocator.allocate(size) : 0;

            chunkId = this.register(spatialKey, chunkData, {
                quadOffset: blockStart * Constants.QUAD_BUFFER_BLOCK_SIZE,
                quadCount,
                chunk
            });
        } else {
            const meta = this.storage.getMeta(chunkId)!;
            const newSize = Math.ceil(quadCount / Constants.QUAD_BUFFER_BLOCK_SIZE);
            const oldSize = Math.ceil(meta.quadCount / Constants.QUAD_BUFFER_BLOCK_SIZE);

            if (newSize > oldSize) {
                if (oldSize > 0) {
                    this.blockAllocator.free(meta.quadOffset / Constants.QUAD_BUFFER_BLOCK_SIZE, oldSize);
                }
                const blockStart = newSize > 0 ? this.blockAllocator.allocate(newSize) : 0;

                meta.quadOffset = blockStart * Constants.QUAD_BUFFER_BLOCK_SIZE;
            }
            meta.quadCount = quadCount;
            this.storage.set(chunkId, chunkData);
        }

        return chunkId;
    }

    public unregisterChunk(chunk: Chunk): number | undefined {
        const spatialKey = chunk.getHash();
        const chunkId = this.keyToId(spatialKey);

        if (chunkId === undefined) {
            return undefined;
        }

        const meta = this.storage.getMeta(chunkId)!;
        if (meta?.mesh) {
            meta.mesh.removeFromParent();
            meta.mesh.geometry.dispose();
            meta.mesh = undefined;
        }

        const size = Math.ceil(meta.quadCount / Constants.QUAD_BUFFER_BLOCK_SIZE);
        this.blockAllocator.free(meta.quadOffset / Constants.QUAD_BUFFER_BLOCK_SIZE, size);

        const lastId = this.storage.size - 1;
        let movedSlot: number | undefined = undefined;

        if (chunkId < lastId) {
            const lastKey = this.idToKey(lastId);
            const lastMeta = this.storage.getMeta(lastId);

            // Copy binary slot data and metadata from lastId to chunkId
            this.storage.copySlot(lastId, chunkId);

            if (lastKey !== undefined) {
                this.keyToIdMap.set(lastKey, chunkId);
            }

            if (lastMeta?.mesh) {
                lastMeta.mesh.userData.chunkOffset = chunkId;
            }

            movedSlot = chunkId;
        }

        this.keyToIdMap.delete(spatialKey);
        this.storage.popSlot();

        return movedSlot;
    }
}
