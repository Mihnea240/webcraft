import { Registry } from "./registry";
import { RegistryCatalog, registryCatalog } from "./registryCatalog";
import { RegistryDelta, RegistryName } from "./registryDescriptor";

/**
 * Minimal per-pack scratch container used by all parsers (in workers or main thread):
 * 1. `registries` + `keyMaps`: lazy 0-based registries for pure data found in this pack.
 * 2. `unlinked`: entries that still contain cross-pack symbols and need per-world linking.
 */
export class PackBuilder {
    public readonly registries = new Map<RegistryName, Registry<any, any>>();
    public readonly keyMaps = new Map<RegistryName, Map<string, number>>();
    public readonly unlinked = new Map<RegistryName, unknown[]>();

    constructor(public readonly catalog: RegistryCatalog = registryCatalog) {}

    /** Lazily creates and returns a 0-based local Registry for `name`. */
    public getRegistry<E = any, M = void>(name: RegistryName): Registry<E, M> {
        let reg = this.registries.get(name);
        if (!reg) {
            const desc = this.catalog.getByName(name);
            if (!desc) {
                throw new Error(`Registry "${name}" is not registered in RegistryCatalog`);
            }
            reg = this.catalog.createRegistryInstance(desc, false);
            this.registries.set(name, reg);
            this.keyMaps.set(name, new Map());
        }
        return reg as Registry<E, M>;
    }

    /** Records a symbol mapping for an entry written into `name`. */
    public mapKey(name: RegistryName, key: string, id: number): void {
        let map = this.keyMaps.get(name);
        if (!map) {
            map = new Map();
            this.keyMaps.set(name, map);
        }
        map.set(key, id);
    }

    /** Appends an unlinked entry for a world-scoped registry and returns its 1-based index (0 = default). */
    public addUnlinked(name: RegistryName, entry: unknown): number {
        let list = this.unlinked.get(name);
        if (!list) {
            list = [];
            this.unlinked.set(name, list);
        }
        list.push(entry);
        return list.length;
    }

    /** Extracts 0-based `RegistryDelta[]` for every pure registry touched in this pack. */
    public extractDeltas(): RegistryDelta[] {
        const deltas: RegistryDelta[] = [];
        for (const [name, reg] of this.registries) {
            const mappings = this.keyMaps.get(name) ?? new Map<string, number>();
            const delta = reg.extractDelta(mappings);
            if (delta.count > 0) {
                deltas.push(delta);
            }
        }
        return deltas;
    }
}
