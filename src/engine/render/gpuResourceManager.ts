import * as Three from 'three/webgpu';

import { AtlasRegistry } from '../resource_manager/registry/atlasRegistry';
import { BlockTextureRegistry } from '../resource_manager/registry/blockTextureRegistry';
import { CubeGeometryRegistry } from '../resource_manager/registry/cubeGeometryRegistry';
import { ResourcePack } from '../resource_manager/RP';

import * as Constants from "@engine/resource_manager/constants";
import { int, storage, struct, texture, uv, vec2 } from 'three/tsl';

import { TSLPacker } from 'bitpacker';
import { ChunkDataStruct, CubeStruct, QuadStruct, RandomOffsetStruct, TextureStruct } from '../packing_schemas';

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
    // --- GPU Storage Attributes & TSL Storage Nodes ---
    public cubeBuffer!: Three.StorageBufferAttribute;
    public cubesNode!: Three.StorageBufferNode<"struct">;

    public textureDescriptorsBuffer!: Three.StorageBufferAttribute;
    public textureDescriptorsNode!: Three.StorageBufferNode<typeof TslTextureType>;

    // Color & MERS Atlas Texture Array Binding (DataArrayTexture)
    public terrainTexture!: Three.DataArrayTexture;
    public indexBuffer!: Three.BufferAttribute;
    public dummyPosition = new Three.BufferAttribute(new Float32Array(3), 3);

    constructor(public resourcePack?: ResourcePack) {
        this.indexBuffer = this.createIndexBuffer(Constants.INITIAL_QUAD_BUFFER_SIZE / 4);
        this.indexBuffer.needsUpdate = true;

        this.initFallbackBuffers();

        if (resourcePack) {
            const cubeBuf = resourcePack.get(CubeGeometryRegistry).storage.buffer;
            if (cubeBuf.byteLength > 0) {
                this.syncFromRegistries(resourcePack);
            }
        }
    }

    /**
     * Initializes minimal fallback buffers if instantiated before a resource pack is available.
     */
    private initFallbackBuffers(): void {
        const [atlasWidth, atlasHeight] = Constants.ATLAS_DIMENSIONS;
        const defaultLayers = 1;

        this.cubeBuffer = new Three.StorageBufferAttribute(
            new Uint32Array(CubeStruct.bucketStride),
            CubeStruct.bucketStride
        );
        this.cubesNode = storage(this.cubeBuffer, TslCubeType, 1);

        this.textureDescriptorsBuffer = new Three.StorageBufferAttribute(
            new Uint32Array(TextureStruct.bucketStride),
            TextureStruct.bucketStride
        );
        this.textureDescriptorsNode = storage(this.textureDescriptorsBuffer, TslTextureType, 1);

        this.terrainTexture = new Three.DataArrayTexture(
            new Uint8Array(atlasWidth * atlasHeight * defaultLayers * 4),
            atlasWidth,
            atlasHeight,
            defaultLayers
        );
        this.terrainTexture.minFilter = Three.NearestMipmapLinearFilter;
        this.terrainTexture.magFilter = Three.NearestFilter;
        this.terrainTexture.needsUpdate = true;
    }

    /**
     * Directly binds decoded binary buffers from registries into the GPU storage nodes and creates the DataArrayTexture.
     */
    public syncFromRegistries(pack: ResourcePack = this.resourcePack!): void {
        this.resourcePack = pack;
        const blockTextureRegistry = pack.get(BlockTextureRegistry);
        const cubeGeometryRegistry = pack.get(CubeGeometryRegistry);
        const atlasRegistry = pack.get(AtlasRegistry);

        // 1. Direct wrap of cube geometries
        const cubeBuf = cubeGeometryRegistry.storage.buffer;
        const cubeArray = cubeBuf.byteLength > 0
            ? new Uint32Array(cubeBuf)
            : new Uint32Array(CubeStruct.bucketStride);
        const cubeCount = Math.max(1, Math.floor(cubeArray.byteLength / (CubeStruct.bucketStride * 4)));

        this.cubeBuffer = new Three.StorageBufferAttribute(cubeArray, CubeStruct.bucketStride);
        if (this.cubesNode) {
            this.cubesNode.value = this.cubeBuffer;
        } else {
            this.cubesNode = storage(this.cubeBuffer, TslCubeType, cubeCount);
        }

        // 2. Direct wrap of texture descriptors
        const textBuf = blockTextureRegistry.storage.buffer;
        const textArray = textBuf.byteLength > 0
            ? new Uint32Array(textBuf)
            : new Uint32Array(TextureStruct.bucketStride);
        const textCount = Math.max(1, Math.floor(textArray.byteLength / (TextureStruct.bucketStride * 4)));

        this.textureDescriptorsBuffer = new Three.StorageBufferAttribute(textArray, TextureStruct.bucketStride);
        if (this.textureDescriptorsNode) {
            this.textureDescriptorsNode.value = this.textureDescriptorsBuffer;
        } else {
            this.textureDescriptorsNode = storage(this.textureDescriptorsBuffer, TslTextureType, textCount);
        }

        // 3. Direct wrap of 2D texture array (DataArrayTexture)
        const [atlasWidth, atlasHeight] = Constants.ATLAS_DIMENSIONS;
        const layerSize = atlasWidth * atlasHeight * 4;
        const rawLayers = Math.floor(atlasRegistry.atlasBuffer.byteLength / layerSize);
        const layers = Math.max(1, rawLayers);
        const colorData = atlasRegistry.atlasBuffer.byteLength >= layerSize
            ? new Uint8Array(atlasRegistry.atlasBuffer, 0, layerSize * layers)
            : new Uint8Array(atlasWidth * atlasHeight * 1 * 4);

        if (!this.terrainTexture) {
            this.terrainTexture = new Three.DataArrayTexture(
                colorData,
                atlasWidth,
                atlasHeight,
                layers
            );
        } else {
            this.terrainTexture.image = {
                data: colorData,
                width: atlasWidth,
                height: atlasHeight,
                depth: layers
            };
        }
        this.terrainTexture.minFilter = Three.NearestMipmapLinearFilter;
        this.terrainTexture.magFilter = Three.NearestFilter;
        this.terrainTexture.generateMipmaps = true;
        this.terrainTexture.needsUpdate = true;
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
     * Precompiles the WebGPU render pipeline in the background using a dummy camera and geometry.
     * If scene is provided, dummyMesh is compiled inside the scene context with the scene's lights.
     */
    public async precompile(
        renderer: Three.WebGPURenderer,
        material: Three.MeshBasicNodeMaterial,
        scene?: Three.Scene,
        camera?: Three.Camera
    ): Promise<void> {
        const dummyGeometry = new Three.BufferGeometry();
        dummyGeometry.setIndex(this.indexBuffer);
        const dummyMesh = new Three.Mesh(dummyGeometry, material);
        const dummyCamera = camera ?? new Three.PerspectiveCamera();

        // 1. Build and log the generated WGSL shaders for inspection
        try {
            const builder = new Three.WGSLNodeBuilder(dummyMesh, renderer) as any;
            builder.camera = dummyCamera;
            builder.build();
            console.groupCollapsed("[GPUResourceManager] Generated Terrain WGSL Shaders");
            console.log("=== VERTEX SHADER ===\n" + builder.vertexShader);
            console.log("=== FRAGMENT SHADER ===\n" + builder.fragmentShader);
            console.groupEnd();
        } catch (e) {
            console.warn("[GPUResourceManager] Could not generate preview WGSL:", e);
        }

        if (scene) {
            scene.add(dummyMesh);
            await renderer.compileAsync(scene, dummyCamera);
            scene.remove(dummyMesh);
        } else {
            await renderer.compileAsync(dummyMesh, dummyCamera);
        }
        console.log("[GPUResourceManager] WebGPU terrain pipeline pre-compiled successfully.");
    }

    /**
     * Creates a material that displays a specific layer of the bound terrain DataArrayTexture.
     * Uses TSL texture().depth(layer) for correct 2D texture array sampling in WebGPU WGSL.
     * @param layer Layer index (0 for Color atlas, 1 for MERS atlas)
     */
    public createAtlasPlaneMaterial(layer: number = 0): Three.MeshBasicNodeMaterial {
        const material = new Three.MeshBasicNodeMaterial({ side: Three.DoubleSide });
        material.colorNode = texture(
            this.terrainTexture,
            vec2(uv().x, uv().y.oneMinus())
        ).depth(int(layer));
        return material;
    }
}
