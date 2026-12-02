import { BinaryBlockPermutation } from "@engine/block/ecs";
import { hash3D } from "@engine/utils/hash3D";
import type { GeometryTemplate, MaterialInstancesTemplate } from "../parsers/components/coreComponentParsers";
import type { ParsedBlockTypeDef } from "../parsers/ecsBlockMapper";
import type { TileDef } from "../parsers/textureMapper";
import type { BlockModel } from "../rp_registries/blockModelRegistry";
import { CullingMode } from "../rp_registries/cullingRegistry";
import type { CubeGeometryMetadata } from "../rp_registries/cubeGeometryRegistry";
import type { VariableBufferStorageUnit } from "../storage";
import type { WorldRegistryContext } from "../worldRegistryContext";
import { CORE_REGISTRIES } from "./defaultCatalog";
import { LoadedPack } from "./packSlice";

/**
 * Resolves a final `texture_id` from a `VariableBufferStorageUnit<Uint16Array>` atlasTiles storage:
 * - `len === 1`: `[1, texId]` fast path
 * - `len > 1`: `[2N, tex0, w0, ...]` weighted spatial hash
 */
export function resolveAtlasTileTextureId(
    storage: VariableBufferStorageUnit<Uint16Array, any>,
    tileId: number,
    worldX: number,
    worldY: number,
    worldZ: number
): number {
    const len = storage.get(tileId);
    if (!len) return 0;
    if (len === 1) return storage.get(tileId + 1);

    const variationCount = len >> 1;
    const roll = hash3D(worldX, worldY, worldZ) % 100;
    let cumulative = 0;

    for (let i = 0; i < variationCount; i++) {
        const pairIdx = tileId + 1 + (i << 1);
        const texId = storage.get(pairIdx);
        const weight = storage.get(pairIdx + 1);
        cumulative += weight;
        if (roll < cumulative || i === variationCount - 1) {
            return texId;
        }
    }
    return 0;
}

/**
 * Bucket 2 resolver for `atlasTiles`: resolves `TileDef` templates against active `blockTextures`.
 */
export function resolveAtlasTiles(worldCtx: WorldRegistryContext, packs: readonly LoadedPack[]): void {
    const regId = worldCtx.catalog.getId(CORE_REGISTRIES.ATLAS_TILES)!;
    const texRegId = worldCtx.catalog.getId(CORE_REGISTRIES.BLOCK_TEXTURES)!;
    const tileReg = worldCtx.getRegistry(regId)!;
    const keyMap = worldCtx.getKeyMap(regId)!;

    // Collect winning TileDefs (higher priority pack overwrites lower)
    const winningDefs = new Map<string, TileDef>();
    const aliases: TileDef[] = [];

    for (const pack of packs) {
        const list = pack.templates.get(regId) as TileDef[] | undefined;
        if (!list) continue;
        for (const def of list) {
            if (def.aliasOf) {
                aliases.push(def);
            } else {
                winningDefs.set(def.key, def);
            }
        }
    }

    for (const [key, def] of winningDefs) {
        if (def.variants.length <= 1) {
            const texKey = def.variants[0]?.textureKey ?? "";
            const texId = worldCtx.resolveBucket1(texRegId, texKey) ?? 0;
            const offset = tileReg.storage.add([texId]);
            keyMap.set(key, offset);
        } else {
            const words: number[] = [];
            for (const v of def.variants) {
                const texId = worldCtx.resolveBucket1(texRegId, v.textureKey) ?? 0;
                words.push(texId, v.weight ?? Math.floor(100 / def.variants.length));
            }
            const offset = tileReg.storage.add(words);
            keyMap.set(key, offset);
        }
    }

    for (const alias of aliases) {
        if (keyMap.has(alias.key)) continue;
        const targetId = keyMap.get(alias.aliasOf!);
        if (targetId !== undefined) {
            keyMap.set(alias.key, targetId);
        }
    }
}

const BUILTIN_CULLING_MODES: Record<string, CullingMode> = {
    "none": CullingMode.NONE,
    "geometry.full_block": CullingMode.FULL_OPAQUE,
    "minecraft:geometry.full_block": CullingMode.FULL_OPAQUE,
    "full_layer": CullingMode.FULL_LAYER,
};

/**
 * Bucket 2 resolver for `minecraft:geometry`: resolves `GeometryTemplate`s into 8-byte `GeometryComponentStruct`.
 */
export function resolveGeometryComponents(worldCtx: WorldRegistryContext, packs: readonly LoadedPack[]): void {
    const geoRegId = worldCtx.catalog.getId(CORE_REGISTRIES.GEOMETRY_COMPONENT)!;
    const modelRegId = worldCtx.catalog.getId(CORE_REGISTRIES.BLOCK_MODELS)!;
    const cullingRegId = worldCtx.catalog.getId(CORE_REGISTRIES.CULLING)!;

    const geoReg = worldCtx.getRegistry(geoRegId)!;
    const keyMap = worldCtx.getKeyMap(geoRegId)!;

    const cullingLayerIds = new Map<string, number>([["default", 0]]);

    for (const pack of packs) {
        const list = pack.templates.get(geoRegId) as GeometryTemplate[] | undefined;
        if (!list) continue;

        for (let i = 0; i < list.length; i++) {
            const tpl = list[i];
            const modelId = worldCtx.resolveBucket1(modelRegId, tpl.identifier) ?? 0;
            const cullingKey = tpl.cullingRule || tpl.identifier;
            const cullingId = worldCtx.resolveBucket1(cullingRegId, cullingKey)
                ?? BUILTIN_CULLING_MODES[cullingKey]
                ?? CullingMode.NONE;

            let boneVisMask = 0xFFFF;
            const model = worldCtx.assetContext.getRegistry<BlockModel>(modelRegId)?.storage.get(modelId);
            if (model && tpl.boneVisibility) {
                for (const [boneName, vis] of Object.entries(tpl.boneVisibility)) {
                    if (vis === false) {
                        const boneIdx = model.boneNameToId.get(boneName);
                        if (boneIdx !== undefined && boneIdx < 16) {
                            boneVisMask &= ~(1 << boneIdx);
                        }
                    }
                }
            }

            const uvLockMask = tpl.uvLock === true ? 0b111111 : 0;
            let cullingLayer = cullingLayerIds.get(tpl.cullingLayer);
            if (cullingLayer === undefined) {
                cullingLayer = cullingLayerIds.size;
                cullingLayerIds.set(tpl.cullingLayer, cullingLayer);
            }

            const id = geoReg.alloc({
                model_id: modelId,
                culling_id: cullingId,
                culling_layer: cullingLayer,
                uv_lock_mask: uvLockMask,
                bone_visibility_mask: boneVisMask,
            });

            // Key by provenance `${packId}:${1-based templateIndex}`
            keyMap.set(`${pack.packId}:${i + 1}`, id);
        }
    }
}

/**
 * Bucket 2 resolver for `minecraft:material_instances` + `worldPermutations`:
 * Resolves each active block's base `BinaryBlockPermutation` with final world-local
 * `geometryId` and `materialInstancesId` (storing 6 `tileId`s per cube in `material_instances`).
 */
export function resolveWorldPermutations(worldCtx: WorldRegistryContext, packs: readonly LoadedPack[]): void {
    const permRegId = worldCtx.catalog.getId(CORE_REGISTRIES.WORLD_PERMUTATIONS)!;
    const blockTypeRegId = worldCtx.catalog.getId(CORE_REGISTRIES.BLOCK_TYPES)!;
    const geoRegId = worldCtx.catalog.getId(CORE_REGISTRIES.GEOMETRY_COMPONENT)!;
    const matRegId = worldCtx.catalog.getId(CORE_REGISTRIES.MATERIAL_INSTANCES_COMPONENT)!;
    const tileRegId = worldCtx.catalog.getId(CORE_REGISTRIES.ATLAS_TILES)!;
    const modelRegId = worldCtx.catalog.getId(CORE_REGISTRIES.BLOCK_MODELS)!;
    const cubeRegId = worldCtx.catalog.getId(CORE_REGISTRIES.CUBE_GEOMETRIES)!;

    const permReg = worldCtx.getRegistry<BinaryBlockPermutation>(permRegId)!;
    const permKeyMap = worldCtx.getKeyMap(permRegId)!;
    const matReg = worldCtx.getRegistry(matRegId)!;
    const geoReg = worldCtx.getRegistry(geoRegId)!;
    const geoKeyMap = worldCtx.getKeyMap(geoRegId)!;
    const tileKeyMap = worldCtx.getKeyMap(tileRegId)!;

    const blockTypeReg = worldCtx.assetContext.getRegistry<ParsedBlockTypeDef>(blockTypeRegId)!;
    const modelReg = worldCtx.assetContext.getRegistry<BlockModel>(modelRegId)!;
    const cubeReg = worldCtx.assetContext.getRegistry<any, CubeGeometryMetadata>(cubeRegId)!;

    // Collect winning block definitions across active packs (top pack wins)
    const winningBlocks = new Map<string, { pack: LoadedPack; typeId: number; def: ParsedBlockTypeDef }>();
    for (const pack of packs) {
        const slice = worldCtx.assetContext.getPackSlice(blockTypeRegId, pack.packId);
        if (!slice) continue;
        for (const [blockId, typeId] of slice.keyToId) {
            const def = blockTypeReg.storage.get(typeId);
            if (def) {
                winningBlocks.set(blockId, { pack, typeId, def });
            }
        }
    }

    for (const [, { pack, typeId, def }] of winningBlocks) {
        // Rehydrate BinaryBlockPermutation from plain `{ slots: Uint16Array }` after worker structured clone
        const perm = new BinaryBlockPermutation(new Uint16Array(def.basePermutation.slots));
        const packId = pack.packId;

        // 1. Resolve geometry template index -> world geometryId
        const geoTplIdx = perm.geometryId;
        const resolvedGeoId = geoTplIdx > 0 ? (geoKeyMap.get(`${packId}:${geoTplIdx}`) ?? 0) : 0;
        perm.geometryId = resolvedGeoId;

        // 2. Resolve material_instances template against the winning model's cubes (6 tileIds per cube)
        const matTplIdx = perm.materialInstancesId;
        const matTemplates = pack.templates.get(matRegId) as MaterialInstancesTemplate[] | undefined;
        const matTpl = matTplIdx > 0 && matTemplates ? matTemplates[matTplIdx - 1] : undefined;

        if (matTpl) {
            const slotToTile = new Map<string, number>();
            for (const slot of matTpl.slots) {
                const tileId = tileKeyMap.get(slot.texture) ?? 0;
                slotToTile.set(slot.slotName, tileId);
            }
            const fallbackTile = slotToTile.get("*") ?? slotToTile.get("all") ?? 0;

            const geoView = resolvedGeoId > 0 ? geoReg.storage.get(resolvedGeoId) : undefined;
            const modelId = geoView ? geoView.model_id : 0;
            const model = modelReg.storage.get(modelId) ?? modelReg.storage.get(0);

            const faceTiles: number[] = [];
            if (model && model.boneData.length > 0) {
                for (let b = 0; b < model.boneData.length; b++) {
                    const bone = model.boneData[b];
                    for (let c = 0; c < bone.cubeCount; c++) {
                        const cubeId = bone.cubeStartId + c;
                        const faceNames = cubeReg.storage.getMeta(cubeId);
                        for (let f = 0; f < 6; f++) {
                            const matName = faceNames ? faceNames[f] : "*";
                            faceTiles.push(slotToTile.get(matName) ?? fallbackTile);
                        }
                    }
                }
            } else {
                // Full unit cube fallback (6 faces)
                for (let f = 0; f < 6; f++) {
                    faceTiles.push(fallbackTile);
                }
            }

            perm.materialInstancesId = matReg.storage.add(faceTiles);
        } else {
            perm.materialInstancesId = 0;
        }

        const permId = permReg.alloc(perm);
        // Key by default BlockDescriptor (`(0 << 16) | typeId`)
        permKeyMap.set(String(typeId & 0xFFFF), permId);
    }
}
