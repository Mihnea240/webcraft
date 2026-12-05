import * as Three from 'three/webgpu';
import * as Constants from "@engine/resource_manager/constants";
import { int, struct, texture, uv, vec2 } from 'three/tsl';

import { TSLPacker } from 'bitpacker';
import { ChunkDataStruct, CubeStruct, QuadStruct, RandomOffsetStruct, TextureStruct } from '../../resource_manager/packing_schemas/rp';

import { StorageBufferBinding } from './storageBufferBinding';

// --- Global TSLPacker instances for schemas ---
export const quadPacker = new TSLPacker(QuadStruct, undefined, false);
export const cubePacker = new TSLPacker(CubeStruct, undefined, false);
export const texturePacker = new TSLPacker(TextureStruct, undefined, false);
export const chunkDataPacker = new TSLPacker(ChunkDataStruct, undefined, false);
export const randomOffsetPacker = new TSLPacker(RandomOffsetStruct, undefined, false);

// --- Auto-generated TSL Storage Node Structs ---
export const TslCubeType = struct({
    data: 'array<vec4<u32>, 3>'
}, "CubeStruct");

export const TslQuadType = quadPacker.getStorageBufferType() as "uvec4";
export const TslTextureType = texturePacker.getStorageBufferType() as "uvec2";
export const TslChunkDataStruct = struct({
    x: "int",
    y: "int",
    z: "int",
}, "ChunkDataStruct");

/**
 * Manages GPU buffers, TSL storage nodes, and texture arrays for the terrain rendering pipeline.
 * Binds directly to binary registry data without dummy stubs.
 */
export class GPUResourceManager {
    // --- Global GPUDevice Singleton ---
    private static _device?: GPUDevice;
    private static _devicePromise?: Promise<GPUDevice>;

    /**
     * Synchronously returns the shared GPUDevice if it has already been acquired.
     */
    public static get device(): GPUDevice | undefined {
        return GPUResourceManager._device;
    }

    /**
     * Returns a promise that resolves to the shared GPUDevice singleton.
     * Can be invoked upfront before any renderer is created or pack loaded.
     */
    public static async getDevice(): Promise<GPUDevice> {
        if (GPUResourceManager._device) {
            return GPUResourceManager._device;
        }

        return GPUResourceManager._devicePromise ??= (async () => {
            if (typeof navigator === "undefined" || !navigator.gpu) {
                throw new Error("[GPUResourceManager] WebGPU is not supported in this environment.");
            }
            const adapter = await navigator.gpu.requestAdapter();
            if (!adapter) {
                throw new Error("[GPUResourceManager] No suitable WebGPU adapter found.");
            }
            const requiredFeatures: GPUFeatureName[] = [];
            if (adapter.features.has("timestamp-query")) {
                requiredFeatures.push("timestamp-query");
            }
            const device = await adapter.requestDevice({ requiredFeatures });
            GPUResourceManager._device = device;
            return device;
        })();
    }

    // --- Modular GPU Storage Bindings ---
    public cubes!: StorageBufferBinding<"struct">;
    public textureDescriptors!: StorageBufferBinding<typeof TslTextureType>;

    // Color & optional MERS Atlas Texture Array Binding (DataArrayTexture)
    public terrainTexture!: Three.DataArrayTexture;
    public terrainTextureNode!: ReturnType<typeof texture>;
    public mersTexture?: Three.DataArrayTexture;

    public indexBuffer!: Three.BufferAttribute;

    constructor() {
        this.indexBuffer = this.createIndexBuffer(Constants.INITIAL_QUAD_BUFFER_SIZE / 4);
        this.indexBuffer.needsUpdate = true;

        this.initFallbackBuffers();
    }

    /**
     * Initializes minimal fallback buffers if instantiated before a resource pack is available.
     */
    private initFallbackBuffers(): void {
        this.initCubeFallback();
        this.initTextureDescriptorFallback();
        this.initAtlasFallback();
    }

    public initCubeFallback(): void {
        this.cubes = new StorageBufferBinding<"struct">(CubeStruct.bucketStride, TslCubeType, 1);
    }

    public initTextureDescriptorFallback(): void {
        this.textureDescriptors = new StorageBufferBinding(TextureStruct.bucketStride, TslTextureType, 1);
    }

    public initAtlasFallback(): void {
        const [atlasWidth, atlasHeight] = Constants.ATLAS_DIMENSIONS;
        const defaultLayers = 1;

        this.terrainTexture = new Three.DataArrayTexture(
            new Uint8Array(atlasWidth * atlasHeight * defaultLayers * 4),
            atlasWidth,
            atlasHeight,
            defaultLayers
        );
        this.terrainTexture.source.dataReady = false;
        this.terrainTexture.minFilter = Three.NearestMipmapLinearFilter;
        this.terrainTexture.magFilter = Three.NearestFilter;
        this.terrainTexture.generateMipmaps = true;
        this.terrainTexture.needsUpdate = true;
        this.terrainTextureNode = texture(this.terrainTexture);
    }

    createIndexBuffer(quadCount: number): Three.BufferAttribute {
        const buffer = new Uint32Array(quadCount * 6);
        for (let i = 0; i < quadCount; i++) {
            const baseIndex = i * 6;
            const vertexBase = i * 4;
            buffer[baseIndex + 0] = vertexBase + 0;
            buffer[baseIndex + 1] = vertexBase + 1;
            buffer[baseIndex + 2] = vertexBase + 2;
            buffer[baseIndex + 3] = vertexBase + 0;
            buffer[baseIndex + 4] = vertexBase + 2;
            buffer[baseIndex + 5] = vertexBase + 3;
        }

        return new Three.BufferAttribute(buffer, 1);
    }

    /**
     * Creates a material that displays a specific layer of the bound terrain DataArrayTexture.
     * Uses TSL texture().depth(layer) for correct 2D texture array sampling in WebGPU WGSL.
     * @param layer Layer index
     * @param useMers Whether to display the MERS atlas layer instead of color
     */
    public createAtlasPlaneMaterial(layer: number = 0, useMers: boolean = false): Three.MeshBasicNodeMaterial {
        const material = new Three.MeshBasicNodeMaterial({ side: Three.DoubleSide });
        const tex = useMers && this.mersTexture ? this.mersTexture : this.terrainTexture;
        material.colorNode = texture(
            tex,
            vec2(uv().x, uv().y.oneMinus())
        ).depth(int(layer));
        return material;
    }
}
