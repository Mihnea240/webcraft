import { InferCPUType } from "bitpacker";
import { BufferStorageUnit } from "../storage/bufferStorageUnit";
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
export class ChunkRenderRegistry {
    public readonly storage = new BufferStorageUnit<typeof ChunkDataStruct, ChunkMeshMetadata>(
        ChunkDataStruct,
        Constants.INITIAL_CHUNK_BUFFER_SIZE / 4, // 4096 chunks
        true
    );

    public readonly keyToIdMap = new Map<number, number>();
    public readonly idToKeyMap = new Map<number, number>();

    public blockAllocator = new BlockAllocator(
        Constants.QUAD_BUFFER_BLOCK_SIZE,
        Constants.INITIAL_QUAD_BUFFER_SIZE / Constants.QUAD_BUFFER_BLOCK_SIZE
    );

    public registerChunk(chunk: Chunk, quadCount: number = 0) {
        const spatialKey = chunk.getHash();
        const [cx, cy, cz] = chunk.worldPosition;
        let chunkId = this.keyToIdMap.get(spatialKey);

        const chunkData = { x: cx, y: cy, z: cz };

        if (chunkId === undefined) {
            const size = Math.ceil(quadCount / Constants.QUAD_BUFFER_BLOCK_SIZE);
            const blockStart = size > 0 ? this.blockAllocator.allocate(size) : 0;

            chunkId = this.storage.add(chunkData, {
                quadOffset: blockStart * Constants.QUAD_BUFFER_BLOCK_SIZE,
                quadCount,
                chunk,
            });
            this.keyToIdMap.set(spatialKey, chunkId);
            this.idToKeyMap.set(chunkId, spatialKey);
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
        const chunkId = this.keyToIdMap.get(spatialKey);
        if (chunkId === undefined) return undefined;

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
            const lastKey = this.idToKeyMap.get(lastId);
            const lastMeta = this.storage.getMeta(lastId);

            this.storage.copySlot(lastId, chunkId);

            if (lastKey !== undefined) {
                this.keyToIdMap.set(lastKey, chunkId);
                this.idToKeyMap.set(chunkId, lastKey);
            }
            if (lastMeta?.mesh) {
                lastMeta.mesh.userData.chunkOffset = chunkId;
            }
            movedSlot = chunkId;
        }

        this.keyToIdMap.delete(spatialKey);
        this.idToKeyMap.delete(lastId);
        this.storage.popSlot();

        return movedSlot;
    }
}
