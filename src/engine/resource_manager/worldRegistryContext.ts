import type { BinaryBlockPermutation } from "@engine/block/ecs";
import { AssetContext } from "./assetContext";
import type { ParsedBlockTypeDef } from "./parsers/ecsBlockMapper";
import {
    CORE_REGISTRIES,
    LoadedPack,
    PackId,
    PackStackSlot,
    Registry,
    RegistryCatalog,
    RegistryDescriptor,
    RegistryId,
    RegistryName,
} from "./registry";

/**
 * World-scoped Bucket 2 container (1 per `World`).
 * Mirrors `AssetContext`'s companion-array layout:
 * - `registries[id]`: pure world-local `Registry` (`scope: "world"`)
 * - `keyMaps[id]`: companion `Map<string, number>` holding this world's resolved `symbol -> id`
 */
export class WorldRegistryContext {
    public readonly catalog: RegistryCatalog;
    public configuredStack: PackStackSlot[] = [];

    /** World-scoped Bucket 2 registries indexed by RegistryId (sparse for context-scoped IDs). */
    public readonly registries: (Registry<any, any> | undefined)[] = [];

    /** Companion resolved symbol maps at the exact same RegistryId index. */
    public readonly keyMaps: (Map<string, number> | undefined)[] = [];

    constructor(public readonly assetContext: AssetContext) {
        this.catalog = assetContext.catalog;
        this.initWorldRegistries();
    }

    private initWorldRegistries(): void {
        for (const desc of this.catalog.getByScope("world")) {
            this.registries[desc.id] = this.catalog.createRegistryInstance(desc);
            this.keyMaps[desc.id] = new Map<string, number>();
        }
    }

    public get activePackIds(): PackId[] {
        const ids: PackId[] = [];
        for (const slot of this.configuredStack) {
            if (slot.enabled && slot.packId) {
                ids.push(slot.packId);
            }
        }
        return ids;
    }

    public get activePacks(): LoadedPack[] {
        const packs: LoadedPack[] = [];
        for (const slot of this.configuredStack) {
            if (!slot.enabled || !slot.packId) continue;
            const pack = this.assetContext.loadedPacks.get(slot.packId);
            if (pack) packs.push(pack);
        }
        return packs;
    }

    public getRegistry<E = any, M = void>(id: RegistryId): Registry<E, M> {
        const reg = this.registries[id];
        if (!reg) {
            throw new Error(`World registry #${id} not found in WorldRegistryContext`);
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

    public getKeyMap(id: RegistryId): Map<string, number> {
        const map = this.keyMaps[id];
        if (!map) {
            throw new Error(`KeyMap for world registry #${id} not found in WorldRegistryContext`);
        }
        return map;
    }

    public getKeyMapByName(name: RegistryName): Map<string, number> {
        const id = this.catalog.getId(name);
        if (id === undefined) {
            throw new Error(`Registry "${name}" is not registered in RegistryCatalog`);
        }
        return this.getKeyMap(id);
    }

    /** Resolves a Bucket 1 symbol across this world's active pack stack (top-to-bottom). */
    public resolveBucket1(registryId: RegistryId, symbol: string): number | undefined {
        return this.assetContext.resolveSymbol(registryId, this.activePackIds, symbol);
    }

    public resolveBucket1ByName(name: RegistryName, symbol: string): number | undefined {
        const id = this.catalog.getId(name);
        return id !== undefined ? this.resolveBucket1(id, symbol) : undefined;
    }

    /** Looks up a resolved Bucket 2 symbol in this world's companion keyMap. */
    public resolveWorldSymbol(registryId: RegistryId, symbol: string): number | undefined {
        return this.keyMaps[registryId]?.get(symbol);
    }

    /** Always returns a valid BinaryBlockPermutation (falls back to default slot 0 transparently). */
    public getPermutationByDescriptor(descriptor: number): BinaryBlockPermutation {
        const permRegId = this.catalog.getId(CORE_REGISTRIES.WORLD_PERMUTATIONS)!;
        const keyMap = this.getKeyMap(permRegId);
        const reg = this.getRegistry<BinaryBlockPermutation>(permRegId);

        const permId = keyMap.get(String(descriptor)) ?? keyMap.get(String(descriptor & 0xFFFF)) ?? 0;
        return reg.storage.get(permId);
    }

    /** Looks up the Bucket 1 ParsedBlockTypeDef for a BlockDescriptor. */
    public getBlockTypeDef(descriptor: number): ParsedBlockTypeDef | undefined {
        return this.assetContext
            .getRegistryByName<ParsedBlockTypeDef>(CORE_REGISTRIES.BLOCK_TYPES)
            .storage.get(descriptor & 0xFFFF);
    }

    /**
     * Replaces the world's configured pack stack, updates `activeWorldRefCount` on
     * `AssetContext`, and rebuilds only the Bucket 2 registries affected by changed packs.
     */
    public setPackStack(nextStack: PackStackSlot[]): RegistryDescriptor<any, any>[] {
        const prevActive = new Set(this.activePackIds);
        this.configuredStack = nextStack.map(s => ({ ...s }));
        const nextActive = new Set(this.activePackIds);

        const touched = new Set<RegistryId>();

        for (const packId of prevActive) {
            if (!nextActive.has(packId)) {
                const pack = this.assetContext.loadedPacks.get(packId);
                if (pack) {
                    pack.activeWorldRefCount = Math.max(0, pack.activeWorldRefCount - 1);
                    for (const regId of pack.touchedRegistries) touched.add(regId);
                }
            }
        }

        for (const packId of nextActive) {
            if (!prevActive.has(packId)) {
                const pack = this.assetContext.loadedPacks.get(packId);
                if (pack) {
                    pack.activeWorldRefCount++;
                    pack.lastActiveTimestamp = performance.now();
                    for (const regId of pack.touchedRegistries) touched.add(regId);
                }
            }
        }

        return this.rebuildDirty(touched);
    }

    /** Toggles a pack slot on or off without losing its priority order in `configuredStack`. */
    public togglePack(urlOrPackId: string, enabled: boolean): RegistryDescriptor<any, any>[] {
        const slot = this.configuredStack.find(s => s.url === urlOrPackId || s.packId === urlOrPackId);
        if (!slot || slot.enabled === enabled) return [];

        slot.enabled = enabled;
        const pack = slot.packId ? this.assetContext.loadedPacks.get(slot.packId) : undefined;
        if (!pack) return [];

        if (enabled) {
            pack.activeWorldRefCount++;
            pack.lastActiveTimestamp = performance.now();
        } else {
            pack.activeWorldRefCount = Math.max(0, pack.activeWorldRefCount - 1);
        }

        return this.rebuildDirty(pack.touchedRegistries);
    }

    /** Moves a pack slot to `newIndex` and rebuilds registries touched by the moved pack. */
    public reorderPack(urlOrPackId: string, newIndex: number): RegistryDescriptor<any, any>[] {
        const oldIndex = this.configuredStack.findIndex(s => s.url === urlOrPackId || s.packId === urlOrPackId);
        if (oldIndex === -1) return [];

        const clamped = Math.max(0, Math.min(this.configuredStack.length - 1, newIndex));
        if (oldIndex === clamped) return [];

        const [slot] = this.configuredStack.splice(oldIndex, 1);
        this.configuredStack.splice(clamped, 0, slot);

        const pack = slot.packId ? this.assetContext.loadedPacks.get(slot.packId) : undefined;
        if (!slot.enabled || !pack) return [];

        return this.rebuildDirty(pack.touchedRegistries);
    }

    /**
     * Topologically rebuilds only the `scope: "world"` registries reachable from `touchedIds`.
     * Returns the descriptors that were rebuilt so callers can check `remeshScope`.
     */
    public rebuildDirty(touchedIds: Iterable<RegistryId>): RegistryDescriptor<any, any>[] {
        const dirty = this.catalog.getDirtyWorldRegistries(touchedIds);
        if (dirty.length === 0) return dirty;

        const packs = this.activePacks;
        for (const desc of dirty) {
            this.registries[desc.id]?.reset();
            this.keyMaps[desc.id]?.clear();
            desc.resolve?.(this, packs);
        }

        return dirty;
    }

    /** Releases this world's active pack references and resets all Bucket 2 tables. */
    public dispose(): void {
        for (const packId of this.activePackIds) {
            const pack = this.assetContext.loadedPacks.get(packId);
            if (pack) {
                pack.activeWorldRefCount = Math.max(0, pack.activeWorldRefCount - 1);
            }
        }
        this.configuredStack.length = 0;
        for (let id = 0; id < this.registries.length; id++) {
            this.registries[id]?.reset();
            this.keyMaps[id]?.clear();
        }
    }
}
