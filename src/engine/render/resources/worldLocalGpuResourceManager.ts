import * as Constants from "@engine/resource_manager/constants";
import * as Three from 'three/webgpu';
import { ChunkDataStruct, QuadStruct } from "../../resource_manager/packing_schemas/rp";
import { AssetContext } from "../../resource_manager/assetContext";
import { ChunkRenderRegistry } from "../../resource_manager/rp_registries/chunkRenderRegistry";
import { World } from "../../world/world";
import { createTerrainMaterial } from "../shaders/terrain/main.tsl";
import { TslChunkDataStruct, TslQuadType } from "./gpuResourceManager";
import { StorageBufferBinding } from "./storageBufferBinding";

/**
 * Manages world-local GPU resources, decoupling rendering buffers from CPU/RAM chunk management.
 * Owns the world's quad storage buffer, chunk metadata storage buffer, and the active terrain material.
 */
export class WorldGpuResourceManager {
    public quads: StorageBufferBinding<typeof TslQuadType>;
    public chunks: StorageBufferBinding<typeof TslChunkDataStruct>;

    public chunkMaterial!: Three.MeshBasicNodeMaterial;

    constructor(public world: World) {
        this.quads = new StorageBufferBinding(
            QuadStruct.bucketStride,
            TslQuadType,
            Constants.INITIAL_QUAD_BUFFER_SIZE
        );

        this.chunks = new StorageBufferBinding(
            ChunkDataStruct.bucketStride,
            TslChunkDataStruct,
            1
        );
    }

    /**
     * Attaches the world's ChunkRenderRegistry storage buffer to the GPU chunk buffer
     * and listens for buffer resize events.
     */
    public attachChunkRegistry(registry: ChunkRenderRegistry): void {
        this.chunks.setFromBuffer(registry.storage.buffer);

        registry.storage.onResize = (newBuffer: ArrayBuffer) => {
            this.chunks.setFromBuffer(newBuffer);
        };
    }

    /**
     * Binds the current world local storage nodes and AssetContext GPU resources to the terrain shader material.
     */
    public initMaterial(assetContext?: AssetContext): void {
        const gpuResources = (assetContext ?? this.world.assetContext)?.gpuResources;
        if (!gpuResources) return;

        this.chunkMaterial = createTerrainMaterial({
            quadsStorageNode: this.quads.node,
            chunksStorageNode: this.chunks.node,
            cubesStorageNode: gpuResources.cubes.node,
            texturesStorageNode: gpuResources.textureDescriptors.node,
            terrainTexture: gpuResources.terrainTexture,
        });
    }

    /**
     * Uploads meshed quads into the GPU quad megabuffer.
     */
    public uploadQuads(quadOffset: number, data: Uint32Array | number[]): void {
        this.quads.setSubRange(quadOffset * QuadStruct.bucketStride, data);
    }

    /**
     * Flags a chunk's slot in the chunk metadata buffer as updated for the GPU driver.
     */
    public markChunkUpdated(chunkId: number): void {
        this.chunks.addUpdateRange(
            chunkId * ChunkDataStruct.bucketStride,
            ChunkDataStruct.bucketStride
        );
    }

    /**
     * Commits pending buffer updates to the GPU for the next frame.
     */
    public commit(): void {
        this.quads.commit();
        this.chunks.commit();
    }
}

