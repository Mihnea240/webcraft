import * as Three from "three/webgpu";
import { GPUResourceManager } from "@engine/render/resources/gpuResourceManager";
import * as Constants from "./constants";
import type { AtlasWorkerBand } from "./parsers/textureMapper";
import {
    CORE_REGISTRIES,
    LoadedPack,
    PackId,
    PackSlice,
    registerDefaultRegistries,
    Registry,
    RegistryCatalog,
    registryCatalog,
    RegistryDelta,
    RegistryId,
    RegistryName,
} from "./registry";
import { StaticComponentSlot } from "@engine/block/ecs";
import type { ParsedBlockTypeDef } from "./parsers/ecsBlockMapper";
import type { BlockModel } from "./rp_registries/blockModelRegistry";
import { WorkerEntryPoint } from "./worker/main";

export interface AssetContextOptions {
    useMers?: boolean;
    catalog?: RegistryCatalog;
}

/**
 * Shared Bucket 1 asset container (scoped to `<webcraft-context>`).
 * Uses parallel same-index arrays keyed by `RegistryId`:
 * - `registries[id]`: pure `Registry` (storage + allocator + optional GPU handler)
 * - `packSlices[id]`: companion `Map<PackId, PackSlice>` tracking per-pack spans & keyToId
 */
export class AssetContext {
    public readonly catalog: RegistryCatalog;
    public readonly useMers: boolean;
    public readonly gpuResources: GPUResourceManager;

    /** Shared Bucket 1 registries indexed by RegistryId (sparse for world-scoped IDs). */
    public readonly registries: (Registry<any, any> | undefined)[] = [];

    /** Companion per-pack slices at the exact same RegistryId index. */
    public readonly packSlices: (Map<PackId, PackSlice> | undefined)[] = [];

    /** Loaded packs keyed by canonical PackId (`"${url}#${hash}"`). */
    public readonly loadedPacks = new Map<PackId, LoadedPack>();

    /** Backing pixel buffer for the shared color DataArrayTexture (grows in whole 2048x2048 layers). */
    public atlasColorBuffer: ArrayBuffer = new ArrayBuffer(Constants.INITIAL_ATLAS_SIZE);
    public atlasLayerCount = 1;

    constructor(options: AssetContextOptions = {}) {
        this.catalog = options.catalog ?? registerDefaultRegistries(registryCatalog);
        this.useMers = options.useMers ?? false;
        this.gpuResources = new GPUResourceManager();

        this.initContextRegistries();
        this.bindGpuResources();
    }

    private initContextRegistries(): void {
        for (const desc of this.catalog.getByScope("context")) {
            this.registries[desc.id] = this.catalog.createRegistryInstance(desc);
            this.packSlices[desc.id] = new Map<PackId, PackSlice>();
        }
    }

    private bindGpuResources(): void {
        const cubeReg = this.getRegistryByName(CORE_REGISTRIES.CUBE_GEOMETRIES);
        if (cubeReg) {
            cubeReg.attachGpuHandler(this.gpuResources.cubes);
        }

        const texReg = this.getRegistryByName(CORE_REGISTRIES.BLOCK_TEXTURES);
        if (texReg) {
            texReg.attachGpuHandler(this.gpuResources.textureDescriptors);
        }
    }

    public getRegistry<E = any, M = void>(id: RegistryId): Registry<E, M> {
        const reg = this.registries[id];
        if (!reg) {
            throw new Error(`Context registry #${id} not found in AssetContext`);
        }
        return reg as Registry<E, M>;
    }

    public getRegistryByName<E = any, M = void>(name: RegistryName): Registry<E, M> {
        const id = this.catalog.getId(name);
        if (id === undefined) {
            throw new Error(`Registry "${name}" is not registered in RegistryCatalog`);
        }
        return this.getRegistry<E, M>(id);
    }

    public getPackSlice(registryId: RegistryId, packId: PackId): PackSlice | undefined {
        return this.packSlices[registryId]?.get(packId);
    }

    public setPackSlice(registryId: RegistryId, packId: PackId, slice: PackSlice): void {
        let map = this.packSlices[registryId];
        if (!map) {
            map = new Map<PackId, PackSlice>();
            this.packSlices[registryId] = map;
        }
        map.set(packId, slice);
    }

    /**
     * Resolves a Bucket 1 symbol across an ordered stack of active PackIds (top-to-bottom).
     */
    public resolveSymbol(registryId: RegistryId, activePackIds: readonly PackId[], symbol: string): number | undefined {
        const sliceMap = this.packSlices[registryId];
        if (!sliceMap) return undefined;

        for (let i = activePackIds.length - 1; i >= 0; i--) {
            const id = sliceMap.get(activePackIds[i])?.keyToId.get(symbol);
            if (id !== undefined) return id;
        }
        return undefined;
    }

    public registerLoadedPack(pack: LoadedPack): void {
        this.loadedPacks.set(pack.packId, pack);
    }

    /**
     * Appends an array of 0-based `RegistryDelta`s (plus optional Bucket 2 raw templates)
     * into this context, creating and registering the resulting `LoadedPack`.
     */
    public applyDeltas(
        packId: PackId,
        url: string,
        deltas: readonly RegistryDelta[],
        templates?: Map<RegistryName, unknown[]>
    ): LoadedPack {
        const pack: LoadedPack = {
            packId,
            url,
            activeWorldRefCount: 0,
            resident: true,
            lastActiveTimestamp: performance.now(),
            templates: new Map<RegistryId, unknown[]>(),
            definedRegistries: new Set<RegistryId>(),
        };

        for (const delta of deltas) {
            const desc = this.catalog.getByName(delta.registryName);
            if (!desc || desc.scope !== "context") continue;

            const registry = this.registries[desc.id];
            if (!registry) continue;

            const slice = registry.appendDelta(delta);
            this.setPackSlice(desc.id, packId, slice);
            pack.definedRegistries.add(desc.id);
        }

        if (templates) {
            for (const [regName, tplList] of templates) {
                const desc = this.catalog.getByName(regName);
                if (!desc) continue;
                pack.templates.set(desc.id, tplList);
                pack.definedRegistries.add(desc.id);
            }
        }

        this.registerLoadedPack(pack);
        return pack;
    }

    /**
     * Fetches a pack `.zip`, parses it in the background Web Worker, applies its
     * Bucket 1 deltas + atlas row bands into this context, and syncs the GPU texture.
     */
    public async loadPack(url: string): Promise<LoadedPack> {
        const packId: PackId = url;
        const existing = this.loadedPacks.get(packId);
        if (existing && existing.resident) return existing;

        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Failed to fetch resource pack from ${url}: ${response.statusText}`);
        }
        const zipBuffer = await response.arrayBuffer();
        const entryPoint = WorkerEntryPoint.getInstance();
        const result = await entryPoint.parsePackToDeltas(zipBuffer, url);

        const pack = this.applyDeltas(packId, url, result.deltas, result.unlinked);

        this.rebaseBlockModelCubes(pack);
        this.rebaseBlockTypeComponents(pack);
        if (result.atlasBands.length > 0) {
            this.applyAtlasBands(pack, result.atlasBands);
        }

        return pack;
    }

    /** Shifts each newly appended BlockModel's 0-based `cubeStartId` to physical `cubeGeometries` IDs. */
    private rebaseBlockModelCubes(pack: LoadedPack): void {
        const cubeRegId = this.catalog.getId(CORE_REGISTRIES.CUBE_GEOMETRIES);
        const modelRegId = this.catalog.getId(CORE_REGISTRIES.BLOCK_MODELS);
        if (cubeRegId === undefined || modelRegId === undefined) return;

        const cubeSlice = this.getPackSlice(cubeRegId, pack.packId);
        const modelSlice = this.getPackSlice(modelRegId, pack.packId);
        const modelReg = this.getRegistry<BlockModel>(modelRegId);
        if (!cubeSlice || !modelSlice || !modelReg || cubeSlice.spans.length === 0) return;

        const cubeShift = cubeSlice.spans[0].start;
        if (cubeShift === 0) return;

        for (const modelId of modelSlice.keyToId.values()) {
            const model = modelReg.storage.get(modelId);
            if (!model) continue;
            for (const bone of model.boneData) {
                if (bone.cubeStartId >= 0) {
                    bone.cubeStartId += cubeShift;
                }
            }
        }
    }

    /** Rebases 1-based local Bucket 1 component IDs in `basePermutation` to physical registry slots. */
    private rebaseBlockTypeComponents(pack: LoadedPack): void {
        const blockTypeRegId = this.catalog.getId(CORE_REGISTRIES.BLOCK_TYPES);
        if (blockTypeRegId === undefined) return;
        const blockSlice = this.getPackSlice(blockTypeRegId, pack.packId);
        if (!blockSlice) return;

        const componentRefs: [StaticComponentSlot, PackSlice | undefined][] = [
            [StaticComponentSlot.TRANSFORMATION, this.getPackSlice(this.catalog.getId(CORE_REGISTRIES.TRANSFORMATION_COMPONENT)!, pack.packId)],
            [StaticComponentSlot.LIGHT, this.getPackSlice(this.catalog.getId(CORE_REGISTRIES.LIGHT_COMPONENT)!, pack.packId)],
            [StaticComponentSlot.COLLISION_BOX, this.getPackSlice(this.catalog.getId(CORE_REGISTRIES.COLLISION_BOX_COMPONENT)!, pack.packId)],
            [StaticComponentSlot.SELECTION_BOX, this.getPackSlice(this.catalog.getId(CORE_REGISTRIES.SELECTION_BOX_COMPONENT)!, pack.packId)],
        ];

        const blockTypeReg = this.getRegistry<ParsedBlockTypeDef>(blockTypeRegId);
        for (const typeId of blockSlice.keyToId.values()) {
            const def = blockTypeReg.storage.get(typeId);
            if (!def) continue;
            const slots = def.basePermutation.slots;
            for (const [slotIdx, slice] of componentRefs) {
                const localPlusOne = slots[slotIdx];
                if (localPlusOne > 0 && slice) {
                    slots[slotIdx] = resolveSliceOffset(slice, localPlusOne - 1);
                }
            }
        }
    }

    /** Allocates row bands in `atlasLayers`, copies band pixels into `atlasColorBuffer`, and syncs GPU texture. */
    public applyAtlasBands(pack: LoadedPack, bands: readonly AtlasWorkerBand[]): void {
        const atlasRegId = this.catalog.getId(CORE_REGISTRIES.ATLAS_LAYERS)!;
        const texRegId = this.catalog.getId(CORE_REGISTRIES.BLOCK_TEXTURES)!;
        const atlasReg = this.getRegistry(atlasRegId)!;
        const texReg = this.getRegistry(texRegId)!;

        const [atlasWidth, atlasHeight] = Constants.ATLAS_DIMENSIONS;
        const rowStrideBytes = atlasWidth * 16 * 4;
        const layerBytes = atlasWidth * atlasHeight * 4;
        const rowsPerLayer = atlasHeight / 16;

        const localLayerToTarget = new Map<number, { layer: number; rowStart: number }>();
        const bandSpans: { start: number; count: number }[] = [];

        for (const band of bands) {
            const bandStart = atlasReg.allocator.alloc(band.rowCount);
            bandSpans.push({ start: bandStart, count: band.rowCount });

            const targetLayer = Math.floor(bandStart / rowsPerLayer);
            const rowStart = bandStart % rowsPerLayer;
            localLayerToTarget.set(band.localLayerIndex, { layer: targetLayer, rowStart });

            const requiredLayers = targetLayer + 1;
            if (requiredLayers > this.atlasLayerCount) {
                this.atlasLayerCount = requiredLayers;
            }
            const requiredBytes = this.atlasLayerCount * layerBytes;
            if (this.atlasColorBuffer.byteLength < requiredBytes) {
                const nextBuf = new ArrayBuffer(requiredBytes);
                new Uint8Array(nextBuf).set(new Uint8Array(this.atlasColorBuffer));
                this.atlasColorBuffer = nextBuf;
            }

            const destOffset = targetLayer * layerBytes + rowStart * rowStrideBytes;
            const copyBytes = band.rowCount * rowStrideBytes;
            new Uint8Array(this.atlasColorBuffer, destOffset, copyBytes)
                .set(new Uint8Array(band.colorBuffer, 0, copyBytes));
        }

        // Shift TextureStruct (atlas_v, atlas_w) for textures owned by this pack
        const texSlice = this.getPackSlice(texRegId, pack.packId);
        if (texSlice) {
            for (const span of texSlice.spans) {
                for (let i = 0; i < span.count; i++) {
                    const texId = span.start + i;
                    const view = texReg.storage.get(texId);
                    const mapping = localLayerToTarget.get(view.atlas_w);
                    if (mapping) {
                        view.atlas_v += mapping.rowStart;
                        view.atlas_w = mapping.layer;
                    }
                }
                texReg.markRangeWritten(span.start, span.count);
            }
        }

        this.setPackSlice(atlasRegId, pack.packId, { spans: bandSpans, keyToId: new Map() });
        pack.definedRegistries.add(atlasRegId);

        // Sync DataArrayTexture on GPUResourceManager
        const colorData = new Uint8Array(this.atlasColorBuffer, 0, this.atlasLayerCount * layerBytes);
        const tex = new Three.DataArrayTexture(colorData, atlasWidth, atlasHeight, this.atlasLayerCount);
        tex.source.dataReady = true;
        tex.minFilter = Three.NearestMipmapLinearFilter;
        tex.magFilter = Three.NearestFilter;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        this.gpuResources.terrainTexture = tex;
        if (this.gpuResources.terrainTextureNode) {
            this.gpuResources.terrainTextureNode.value = tex;
        }
    }

    /**
     * Unloads a pack and frees all of its spans across every registry it defines
     * (including atlas row bands) if no active world references it.
     */
    public unloadPack(packId: PackId): boolean {
        const pack = this.loadedPacks.get(packId);
        if (!pack || pack.activeWorldRefCount > 0) return false;

        for (const regId of pack.definedRegistries) {
            const sliceMap = this.packSlices[regId];
            const slice = sliceMap?.get(packId);
            if (slice) {
                this.registries[regId]?.freeSpans(slice.spans);
                sliceMap!.delete(packId);
            }
        }

        pack.templates.clear();
        pack.resident = false;
        this.loadedPacks.delete(packId);
        return true;
    }

    /** Resets all Bucket 1 registries and companion slices (used by compaction). */
    public resetAll(): void {
        for (let id = 0; id < this.registries.length; id++) {
            this.registries[id]?.reset();
            this.packSlices[id]?.clear();
        }
        this.loadedPacks.clear();
    }
}

function resolveSliceOffset(slice: PackSlice, localOffset: number): number {
    let remaining = localOffset;
    for (const span of slice.spans) {
        if (remaining < span.count) return span.start + remaining;
        remaining -= span.count;
    }
    return 0;
}
