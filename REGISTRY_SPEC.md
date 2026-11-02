# ResourceRegistry, StorageUnit & External Storage IO Specification

> Companion specification to [`TECHNICAL_SPEC.md`](file:///home/mihnea/web/webcraft/TECHNICAL_SPEC.md) (§5). Defines the responsibilities and TypeScript contracts for `StorageUnit`, `ResourceRegistry`, per-registry `VolatileType` shapes, and the external `PackStorageIO` system.

---

## 1. Separation of Concerns

To keep every class single-purpose and scalable, responsibilities are split across three decoupled layers:

| Layer | Responsibility | What it does NOT do |
| :--- | :--- | :--- |
| **1. `StorageUnit<E, M>`** | Pure in-memory data & metadata management (`get`, `set`, `getMeta`, `setMeta`, `add`, `writePointer`). | Does **not** know about string keys, pack linked-lists, slices, deltas, workers, or IndexedDB. |
| **2. `ResourceRegistry<E, M, K, V>`** | Linked-list pack hierarchy (`parent`), slice bounds (`sliceStart`, `sliceCount`), static symbol map (`keyToIdMap`), and **registry-specific volatile entries (`volatileEntries: V[]` + `bindVolatile`)**. | Does **not** forward `StorageUnit` methods (`get`, `set`, `getMeta`, `setMeta`, `writePointer`) and does **not** contain buffer-slicing or IndexedDB code. |
| **3. External System (`PackStorageIO`)** | Visitor-like external service using a `Map<Constructor, StorageIOHandler>` keyed by `registry.storage.constructor` to extract/apply storage slices, persist `keyToIdMap` and opaque `volatileEntries: V[]` to IndexedDB, and trigger `registry.bindVolatile(entries, activeHead)`. | Does **not** need to know the internal shape of any registry's `VolatileType`. |

---

## 2. `StorageUnit<ElementType, MetaType>` Contract (Pure Data + Metadata)

### Why `MetaType` (`getMeta` / `setMeta`) Lives on `StorageUnit`
Binary storage units (`BufferStorageUnit` and `VariableBufferStorageUnit`) store raw GPU/CPU `ArrayBuffer` records, while several registries require a 1:1 CPU-side companion object at the same integer ID:
- **`BlockPermutationRegistry`:** Binary `Uint16Array` of component IDs + `BlockType` reference in `metadata[id]`.
- **`ChunkRenderRegistry`:** Binary `ChunkDataStruct` + `ChunkRenderMeta` (`quadOffset`, `quadCount`, `Three.Mesh`) in `metadata[id]`.
- **`CubeGeometryRegistry`:** Binary `CubeStruct` + per-face material slot names in `metadata[id]`.
- **`CullingRegistry`:** Culling bitmasks + rule metadata in `metadata[id]`.

### Interface

`StorageUnit` stays completely free of serialization/slicing tags or methods:

```ts
export interface StorageUnit<ElementType, MetaType = void> {
    readonly useMetadata: boolean;
    readonly size: number;
    readonly capacity?: number;

    get(id: number): ElementType;
    set(id: number, value: Partial<ElementType> | ElementType): void;

    getMeta(id: number): MetaType | undefined;
    setMeta(id: number, value: MetaType): void;

    writePointer(): number;
    add(value?: Partial<ElementType> | ElementType, meta?: MetaType): number;

    onResize?: (newBuffer: ArrayBuffer) => void;
}
```

---

## 3. `ResourceRegistry<ElementType, MetaType, KeyType, VolatileType>` Contract

Each registry subclass defines its own personalized **`VolatileType`** (`V = never` by default for non-volatile registries) and implements `bindVolatile(entries: V[], activeHead: ResourcePack)` to patch its own `this.storage` in-place:

```ts
export abstract class ResourceRegistry<
    ElementType,
    MetaType = void,
    KeyType = string,
    VolatileType = never
> {
    public readonly storage: StorageUnit<ElementType, MetaType>;

    /** Start index and length of this pack node's slice inside `this.storage`. */
    public sliceStart: number = 0;
    public sliceCount: number = 0;

    /** Static symbol -> physical ID map for entries defined in this pack. */
    public readonly keyToIdMap = new Map<KeyType, number>();

    /**
     * Registry-specific volatile foreign-key descriptors collected during worker parsing.
     * Persisted as an opaque array to IndexedDB by `PackStorageIO` and cleared from RAM after binding.
     */
    public volatileEntries: VolatileType[] = [];

    constructor(
        public readonly registryName: string,
        public parent?: ResourceRegistry<ElementType, MetaType, KeyType, VolatileType>
    ) {
        this.storage = parent ? parent.storage : this.createStorageUnit();
        this.sliceStart = this.storage.writePointer();
    }

    abstract createStorageUnit(): StorageUnit<ElementType, MetaType>;

    // --- Registration (Bridges Symbol Map -> StorageUnit) ---

    public register(key: KeyType, value?: Partial<ElementType> | ElementType, meta?: MetaType): number {
        const id = this.storage.add(value, meta);
        this.keyToIdMap.set(key, id);
        this.sliceCount = this.storage.writePointer() - this.sliceStart;
        return id;
    }

    public alias(aliasKey: KeyType, target: number | KeyType): boolean {
        const id = typeof target === "number" ? target : this.keyToId(target);
        if (id === undefined) return false;
        this.keyToIdMap.set(aliasKey, id);
        return true;
    }

    public addVolatile(entry: VolatileType): void {
        this.volatileEntries.push(entry);
    }

    /**
     * Implemented by volatile registry subclasses to resolve their personalized `VolatileType`
     * entries against `activeHead` and mutate `this.storage` in-place.
     */
    public bindVolatile(_entries: VolatileType[], _activeHead: ResourcePack): void {}

    // --- Linked-List Contract ---

    public keyToId(key: KeyType): number | undefined {
        return this.keyToIdMap.get(key) ?? this.parent?.keyToId(key);
    }

    public idToKey(id: number): KeyType | undefined {
        for (const [key, mappedId] of this.keyToIdMap) {
            if (mappedId === id) return key;
        }
        return this.parent?.idToKey(id);
    }

    public removeNode(node: ResourceRegistry<ElementType, MetaType, KeyType, VolatileType>): void {
        if (this === node) return;
        let curr: ResourceRegistry<ElementType, MetaType, KeyType, VolatileType> | undefined = this;
        while (curr) {
            if (curr.parent === node) {
                curr.parent = node.parent;
                return;
            }
            curr = curr.parent;
        }
    }
}
```

### Personalized `VolatileType` Shapes per Registry

Because each registry knows which target registry it references and how its own `StorageUnit` is laid out, `VolatileType` is compact and strongly typed per subclass:

| Registry Subclass | Personalized `VolatileType` | What `bindVolatile(entries, activeHead)` Does |
| :--- | :--- | :--- |
| **`AtlasTileRegistry`** | `[localWordOffset: number, texturePath: string]` | Resolves `texId = activeHead.blockTextureRegistry.keyToId(texturePath)` and writes `texId` into `this.storage`'s backing `Uint16Array` at `payloadBase + localWordOffset`. |
| **`BlockTextureRegistry`** *(custom AO slots)* | `{ localId: number; basePath: string; ao: number }` | Resolves `baseTexId = activeHead.blockTextureRegistry.keyToId(basePath)`, copies `TextureStruct[baseTexId]` into `this.sliceStart + localId`, and stamps `ambient_occlusion = ao`. |
| **`GeometryComponentRegistry`** | `{ localId: number; modelName: string; cullingName?: string; scale?: [number, number, number]; offset?: [number, number, number] }` | Resolves `modelId` from `activeHead.modelRegistry` and `cullingId` from `activeHead.cullingRegistry` (and updates derived cubes if `scale`/`offset` present), writing them in-place at `this.sliceStart + localId`. |
| **`MaterialInstancesComponentRegistry`** | `[localWordOffset: number, tileName: string]` | Resolves `tileId = activeHead.atlasTileRegistry.keyToId(tileName)` and writes `tileId` into `this.storage`'s backing `Uint16Array` at `payloadBase + localWordOffset`. |
| **Non-volatile registries** (`CubeGeometry`, `Culling`, `BlockPermutation`, pure-value components) | `never` (`volatileEntries` is always `[]`) | No-op. |

---

## 4. External Visitor-Like System (`PackStorageIO` via `storage.constructor`)

`PackStorageIO` dispatches in $O(1)$ using `this.handlers.get(registry.storage.constructor)` and treats `registry.volatileEntries` as an opaque array saved to and loaded from IndexedDB:

```ts
export type Constructor<T = any> = abstract new (...args: any[]) => T;

export interface StorageSlice<MetaType = unknown> {
    count: number;
    buffer?: ArrayBuffer;
    headerBuffer?: ArrayBuffer;
    items?: unknown[];
    metadata?: MetaType[];
    transferables?: ArrayBuffer[];
}

export interface RegistryDeltaRecord<KeyType = unknown, MetaType = unknown, VolatileType = unknown> {
    registryName: string;
    slice: StorageSlice<MetaType>;
    mappings: [KeyType, number][];
    volatileEntries: VolatileType[];
}

export interface StorageIOHandler<S extends StorageUnit<any, any>> {
    extract(storage: S, start: number, count: number): StorageSlice;
    apply(storage: S, slice: StorageSlice): void;
}

export class PackStorageIO {
    private static readonly handlers = new Map<Constructor<StorageUnit<any, any>>, StorageIOHandler<any>>();

    /** Registers an IO handler for a specific StorageUnit class constructor. */
    static registerHandler<S extends StorageUnit<any, any>>(
        ctor: Constructor<S>,
        handler: StorageIOHandler<S>
    ): void {
        this.handlers.set(ctor, handler);
    }

    /** Extracts a 0-based slice + rebased mappings + opaque volatileEntries from a registry. */
    static extractRecord<E, M, K, V>(
        registry: ResourceRegistry<E, M, K, V>
    ): RegistryDeltaRecord<K, M, V> {
        const handler = this.handlers.get(registry.storage.constructor as Constructor);
        if (!handler) {
            throw new Error(`No StorageIOHandler registered for ${registry.storage.constructor.name}`);
        }

        const { sliceStart, sliceCount } = registry;
        const mappings: [K, number][] = [];
        for (const [key, id] of registry.keyToIdMap) {
            if (id >= sliceStart) mappings.push([key, id - sliceStart]);
        }

        return {
            registryName: registry.registryName,
            slice: handler.extract(registry.storage, sliceStart, sliceCount),
            mappings,
            volatileEntries: registry.volatileEntries
        };
    }

    /** Appends a cached RegistryDeltaRecord onto a target `ResourceRegistry`. */
    static applyRecord<E, M, K, V>(
        registry: ResourceRegistry<E, M, K, V>,
        record: RegistryDeltaRecord<K, M, V>
    ): number {
        const handler = this.handlers.get(registry.storage.constructor as Constructor);
        if (!handler) {
            throw new Error(`No StorageIOHandler registered for ${registry.storage.constructor.name}`);
        }

        const baseId = registry.storage.writePointer();
        registry.sliceStart = baseId;
        registry.sliceCount = record.slice.count;

        handler.apply(registry.storage, record.slice);

        for (const [key, localOffset] of record.mappings) {
            registry.keyToIdMap.set(key, baseId + localOffset);
        }
        return baseId;
    }

    /**
     * Loads `volatileEntries` from IndexedDB (if not still in RAM), delegates in-place
     * patching to `registry.bindVolatile(entries, activeHead)`, and clears RAM strings.
     */
    static async bindVolatile<E, M, K, V>(
        packUrl: string,
        registry: ResourceRegistry<E, M, K, V>,
        activeHead: ResourcePack,
        idb: PackIDB
    ): Promise<void> {
        const entries = registry.volatileEntries.length > 0
            ? registry.volatileEntries
            : await idb.getVolatileEntries<V>(packUrl, registry.registryName);

        if (entries && entries.length > 0) {
            registry.bindVolatile(entries, activeHead);
        }

        registry.volatileEntries = []; // Free symbol strings from RAM
    }
}
```

