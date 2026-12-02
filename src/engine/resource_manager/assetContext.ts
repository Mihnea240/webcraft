import { GPUResourceManager } from "@engine/render/resources/gpuResourceManager";
import {
    CORE_REGISTRIES,
    LoadedPack,
    PackId,
    PackSlice,
    registerDefaultRegistries,
    Registry,
    RegistryCatalog,
    registryCatalog,
    RegistryId,
    RegistryName,
} from "./registry";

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

    public getRegistry<E = any, M = void>(id: RegistryId): Registry<E, M> | undefined {
        return this.registries[id] as Registry<E, M> | undefined;
    }

    public getRegistryByName<E = any, M = void>(name: RegistryName): Registry<E, M> | undefined {
        const id = this.catalog.getId(name);
        return id !== undefined ? this.getRegistry<E, M>(id) : undefined;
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
        this.loadedPacks.set(pack.handle.packId, pack);
    }

    /**
     * Unloads a pack and frees all of its spans across every touched registry
     * (including atlas row bands) if no active world references it.
     */
    public unloadPack(packId: PackId): boolean {
        const pack = this.loadedPacks.get(packId);
        if (!pack || pack.activeWorldRefCount > 0) return false;

        for (const regId of pack.touchedRegistries) {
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
