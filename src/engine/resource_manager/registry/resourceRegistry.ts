import { StorageUnit } from "../../registry/storageUnit";
import type { ResourcePack } from "../RP";

export abstract class ResourceRegistry<
    ElementType,
    MetaType = void,
    KeyType = string,
    VolatileType = never
> {
    public static readonly registryName: string;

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
        public parent?: ResourceRegistry<ElementType, MetaType, KeyType, VolatileType>
    ) {
        this.storage = parent ? parent.storage : this.createStorageUnit();
        this.sliceStart = this.storage.writePointer();
    }

    public get registryName(): string {
        return (this.constructor as typeof ResourceRegistry).registryName || this.constructor.name;
    }

    abstract createStorageUnit(): StorageUnit<ElementType, MetaType>;

    // --- Registration (Bridges Symbol Map -> StorageUnit) ---

    public register(key: KeyType, value?: any, meta?: MetaType): number {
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
