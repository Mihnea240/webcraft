import { BinaryBlockPermutation, STATIC_COMPONENT_COUNT, StaticComponentSlot } from "@engine/block/ecs";
import { BlockModel } from "../rp_registries/blockModelRegistry";
import type { CullingRule } from "../rp_registries/cullingRegistry";
import * as Constants from "../constants";
import {
    AABBStruct,
    GeometryComponentStruct,
    LightComponentStruct,
    TransformationComponentStruct,
} from "../packing_schemas/components";
import { CubeStruct } from "../packing_schemas/rp/cube";
import { RandomOffsetStruct } from "../packing_schemas/rp/random_offset";
import { TextureStruct } from "../packing_schemas/rp/texture";
import { FreeSlotAllocator, SlabAllocator } from "../allocators";
import {
    ArrayStorageUnit,
    BufferStorageUnit,
    TypedArrayStorageUnit,
    VariableBufferStorageUnit,
} from "../storage";
import { RegistryCatalog, registryCatalog } from "./registryCatalog";
import {
    resolveAtlasTiles,
    resolveGeometryComponents,
    resolveWorldPermutations,
} from "./defaultResolvers";

export const CORE_REGISTRIES = {
    // Core Bucket 1 assets
    ATLAS_LAYERS: "atlasLayers",
    BLOCK_TEXTURES: "blockTextures",
    CUBE_GEOMETRIES: "cubeGeometries",
    BLOCK_MODELS: "blockModels",
    CULLING_LAYERS: "cullingLayers",
    CULLING: "culling",
    BLOCK_TYPES: "blockTypes",

    // Bucket 1 pure block components (static perm[2..5] + cold perm[6+])
    TRANSFORMATION_COMPONENT: "minecraft:transformation",
    LIGHT_COMPONENT: "minecraft:light",
    COLLISION_BOX_COMPONENT: "minecraft:collision_box",
    SELECTION_BOX_COMPONENT: "minecraft:selection_box",
    RANDOM_OFFSET_COMPONENT: "minecraft:random_offset",
    TAGS_COMPONENT: "minecraft:tags",

    // Bucket 2 world-scoped tables & visual components (static perm[0..1])
    ATLAS_TILES: "atlasTiles",
    GEOMETRY_COMPONENT: "minecraft:geometry",
    MATERIAL_INSTANCES_COMPONENT: "minecraft:material_instances",
    WORLD_PERMUTATIONS: "worldPermutations",
} as const;

/**
 * Registers the core context-scoped (Bucket 1) and world-scoped (Bucket 2) registries
 * — including the binary ECS block component registries — into `catalog`.
 * Pure structural definitions only; JSON parsers stay separate in `parsers/`.
 */
export function registerDefaultRegistries(catalog: RegistryCatalog = registryCatalog): RegistryCatalog {
    // --- Context-scoped (Bucket 1): Core Assets ---
    catalog.register({
        name: CORE_REGISTRIES.ATLAS_LAYERS,
        scope: "context",
        storageKind: "atlas_2d",
        remeshScope: "chunk_mesh",
        createStorage: () => new ArrayStorageUnit(0, true),
        // 64 layers * 128 rows/layer, boundary=128 so no band crosses a layer
        createAllocator: () => new SlabAllocator(64 * 128, 128),
    });

    catalog.register({
        name: CORE_REGISTRIES.BLOCK_TEXTURES,
        scope: "context",
        storageKind: "fixed_buffer",
        remeshScope: "chunk_mesh",
        onInit: (r) => { r.alloc(); },
        createStorage: () => new BufferStorageUnit(
            TextureStruct,
            Constants.INITIAL_TEXTURE_DESCRIPTOR_BUFFER_SIZE / TextureStruct.stride,
            true
        ),
        createAllocator: () => new FreeSlotAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.CUBE_GEOMETRIES,
        scope: "context",
        storageKind: "fixed_buffer",
        remeshScope: "chunk_mesh",
        onInit: (r) => { r.alloc(); },
        createStorage: () => new BufferStorageUnit(CubeStruct, 4096, true),
        createAllocator: () => new SlabAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.BLOCK_MODELS,
        scope: "context",
        storageKind: "array",
        remeshScope: "chunk_mesh",
        onInit: (r) => { r.alloc(new BlockModel()); },
        createStorage: () => new ArrayStorageUnit<BlockModel>(1024, false),
        createAllocator: () => new FreeSlotAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.CULLING_LAYERS,
        scope: "context",
        storageKind: "array",
        remeshScope: "chunk_mesh",
        createStorage: () => new ArrayStorageUnit(64, false),
        createAllocator: () => new FreeSlotAllocator(256),
    });

    catalog.register({
        name: CORE_REGISTRIES.CULLING,
        scope: "context",
        storageKind: "array",
        remeshScope: "chunk_mesh",
        // Built-in slots: 0 = NONE, 1 = FULL_OPAQUE, 2 = FULL_LAYER
        onInit: (r) => { r.alloc([]); r.alloc([]); r.alloc([]); },
        createStorage: () => new ArrayStorageUnit<CullingRule[], string[]>(1024, true),
        createAllocator: () => new FreeSlotAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.BLOCK_TYPES,
        scope: "context",
        storageKind: "array",
        remeshScope: "block_palette",
        onInit: (r) => { r.alloc(); },
        createStorage: () => new ArrayStorageUnit(1024, false),
        createAllocator: () => new FreeSlotAllocator(65536),
    });

    // --- Context-scoped (Bucket 1): Pure Binary ECS Block Components ---
    catalog.register({
        name: CORE_REGISTRIES.TRANSFORMATION_COMPONENT,
        scope: "context",
        storageKind: "fixed_buffer",
        remeshScope: "chunk_mesh",
        componentSlotId: StaticComponentSlot.TRANSFORMATION,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new TypedArrayStorageUnit(Uint8Array, 64, false, TransformationComponentStruct),
        createAllocator: () => new FreeSlotAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.LIGHT_COMPONENT,
        scope: "context",
        storageKind: "fixed_buffer",
        remeshScope: "chunk_mesh",
        componentSlotId: StaticComponentSlot.LIGHT,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new TypedArrayStorageUnit(Uint8Array, 256, false, LightComponentStruct),
        createAllocator: () => new FreeSlotAllocator(256),
    });

    catalog.register({
        name: CORE_REGISTRIES.COLLISION_BOX_COMPONENT,
        scope: "context",
        storageKind: "variable_buffer",
        remeshScope: "none",
        componentSlotId: StaticComponentSlot.COLLISION_BOX,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new VariableBufferStorageUnit(Uint16Array, 2048, false),
        createAllocator: () => new SlabAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.SELECTION_BOX_COMPONENT,
        scope: "context",
        storageKind: "fixed_buffer",
        remeshScope: "none",
        componentSlotId: StaticComponentSlot.SELECTION_BOX,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new BufferStorageUnit(AABBStruct, 512, false),
        createAllocator: () => new FreeSlotAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.RANDOM_OFFSET_COMPONENT,
        scope: "context",
        storageKind: "fixed_buffer",
        remeshScope: "chunk_mesh",
        componentSlotId: 6,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new BufferStorageUnit(RandomOffsetStruct, 256, false),
        createAllocator: () => new FreeSlotAllocator(256),
    });

    catalog.register({
        name: CORE_REGISTRIES.TAGS_COMPONENT,
        scope: "context",
        storageKind: "variable_buffer",
        remeshScope: "none",
        componentSlotId: 7,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new VariableBufferStorageUnit(Uint16Array, 2048, false),
        createAllocator: () => new SlabAllocator(65536),
    });

    // --- World-scoped (Bucket 2): Resolved Visual Tables & Components ---
    catalog.register({
        name: CORE_REGISTRIES.ATLAS_TILES,
        scope: "world",
        storageKind: "variable_buffer",
        dependencies: [CORE_REGISTRIES.BLOCK_TEXTURES],
        remeshScope: "chunk_mesh",
        createStorage: () => new VariableBufferStorageUnit(Uint16Array, 4096, false),
        createAllocator: () => new SlabAllocator(65536),
        resolve: resolveAtlasTiles,
    });

    catalog.register({
        name: CORE_REGISTRIES.GEOMETRY_COMPONENT,
        scope: "world",
        storageKind: "fixed_buffer",
        dependencies: [
            CORE_REGISTRIES.BLOCK_MODELS,
            CORE_REGISTRIES.CULLING,
            CORE_REGISTRIES.CULLING_LAYERS,
        ],
        remeshScope: "chunk_mesh",
        componentSlotId: StaticComponentSlot.GEOMETRY,
        onInit: (r) => {
            r.alloc({
                model_id: 0,
                culling_id: 0,
                culling_layer: 0,
                uv_lock_mask: 0,
                bone_visibility_mask: 0xFFFF,
            });
        },
        createStorage: () => new BufferStorageUnit(GeometryComponentStruct, 1024, false),
        createAllocator: () => new FreeSlotAllocator(65536),
        resolve: resolveGeometryComponents,
    });

    catalog.register({
        name: CORE_REGISTRIES.MATERIAL_INSTANCES_COMPONENT,
        scope: "world",
        storageKind: "variable_buffer",
        dependencies: [
            CORE_REGISTRIES.ATLAS_TILES,
            CORE_REGISTRIES.GEOMETRY_COMPONENT,
        ],
        remeshScope: "chunk_mesh",
        componentSlotId: StaticComponentSlot.MATERIAL_INSTANCES,
        onInit: (r) => { r.alloc(); },
        createStorage: () => new VariableBufferStorageUnit(Uint16Array, 4096, false),
        createAllocator: () => new SlabAllocator(65536),
    });

    catalog.register({
        name: CORE_REGISTRIES.WORLD_PERMUTATIONS,
        scope: "world",
        storageKind: "array",
        dependencies: [
            CORE_REGISTRIES.BLOCK_TYPES,
            CORE_REGISTRIES.GEOMETRY_COMPONENT,
            CORE_REGISTRIES.MATERIAL_INSTANCES_COMPONENT,
        ],
        remeshScope: "block_palette",
        onInit: (r) => { r.alloc(new BinaryBlockPermutation(STATIC_COMPONENT_COUNT)); },
        createStorage: () => new ArrayStorageUnit<BinaryBlockPermutation>(4096, false),
        createAllocator: () => new FreeSlotAllocator(65536),
        resolve: resolveWorldPermutations,
    });

    return catalog;
}
