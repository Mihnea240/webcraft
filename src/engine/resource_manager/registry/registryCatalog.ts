import { Registry } from "./registry";
import { RegistryDescriptor, RegistryDescriptorInput, RegistryId, RegistryName, RegistryScope } from "./registryDescriptor";

/**
 * Global catalog of all registered RegistryDescriptors.
 * Assigns dense numeric IDs (0..N), instantiates registries by scope,
 * and computes topologically ordered dirty world registries from dependency edges.
 */
export class RegistryCatalog {
    private readonly descriptorsById: RegistryDescriptor<any, any>[] = [];
    private readonly descriptorsByName = new Map<RegistryName, RegistryDescriptor<any, any>>();

    private topoOrderCache?: RegistryDescriptor<any, any>[];
    private dependentsById?: Map<RegistryId, RegistryId[]>;

    public register<E = any, M = void>(input: RegistryDescriptorInput<E, M>): RegistryDescriptor<E, M> {
        const existing = this.descriptorsByName.get(input.name);
        if (existing) {
            return existing as RegistryDescriptor<E, M>;
        }

        const id = this.descriptorsById.length;
        const descriptor: RegistryDescriptor<E, M> = {
            ...input,
            id,
            dependencies: input.dependencies ?? [],
            remeshScope: input.remeshScope ?? "none",
        };

        this.descriptorsById.push(descriptor);
        this.descriptorsByName.set(descriptor.name, descriptor);
        this.topoOrderCache = undefined;
        this.dependentsById = undefined;
        return descriptor;
    }

    public get size(): number {
        return this.descriptorsById.length;
    }

    public getById<E = any, M = void>(id: RegistryId): RegistryDescriptor<E, M> | undefined {
        return this.descriptorsById[id];
    }

    public getByName<E = any, M = void>(name: RegistryName): RegistryDescriptor<E, M> | undefined {
        return this.descriptorsByName.get(name);
    }

    public getId(name: RegistryName): RegistryId | undefined {
        return this.descriptorsByName.get(name)?.id;
    }

    public getAll(): readonly RegistryDescriptor<any, any>[] {
        return this.descriptorsById;
    }

    public getByScope(scope: RegistryScope): RegistryDescriptor<any, any>[] {
        return this.descriptorsById.filter(d => d.scope === scope);
    }

    public createRegistryInstance<E = any, M = void>(
        descriptor: RegistryDescriptor<E, M>,
        runInit: boolean = true
    ): Registry<E, M> {
        return descriptor.createRegistry
            ? descriptor.createRegistry(descriptor, runInit)
            : new Registry<E, M>(descriptor, runInit);
    }

    /**
     * Returns all registered descriptors in topological dependency order (Kahn's algorithm).
     */
    public getTopologicalOrder(): readonly RegistryDescriptor<any, any>[] {
        if (this.topoOrderCache) return this.topoOrderCache;

        const inDegree = new Map<RegistryId, number>();
        const dependents = new Map<RegistryId, RegistryId[]>();

        for (const desc of this.descriptorsById) {
            inDegree.set(desc.id, 0);
            dependents.set(desc.id, []);
        }

        for (const desc of this.descriptorsById) {
            for (const depName of desc.dependencies) {
                const dep = this.descriptorsByName.get(depName);
                if (!dep) {
                    throw new Error(`Registry "${desc.name}" depends on unknown registry "${depName}"`);
                }
                dependents.get(dep.id)!.push(desc.id);
                inDegree.set(desc.id, (inDegree.get(desc.id) ?? 0) + 1);
            }
        }

        const queue: RegistryId[] = [];
        for (const [id, deg] of inDegree) {
            if (deg === 0) queue.push(id);
        }

        const sorted: RegistryDescriptor<any, any>[] = [];
        let head = 0;
        while (head < queue.length) {
            const id = queue[head++];
            sorted.push(this.descriptorsById[id]);
            for (const nextId of dependents.get(id)!) {
                const nextDeg = inDegree.get(nextId)! - 1;
                inDegree.set(nextId, nextDeg);
                if (nextDeg === 0) queue.push(nextId);
            }
        }

        if (sorted.length !== this.descriptorsById.length) {
            throw new Error("Cycle detected in RegistryCatalog dependencies");
        }

        this.topoOrderCache = sorted;
        this.dependentsById = dependents;
        return sorted;
    }

    /**
     * Given a set of touched RegistryIds, returns all reachable `scope: "world"`
     * registries in topological rebuild order.
     */
    public getDirtyWorldRegistries(touchedIds: Iterable<RegistryId>): RegistryDescriptor<any, any>[] {
        const order = this.getTopologicalOrder();
        const dependents = this.dependentsById!;
        const reachable = new Set<RegistryId>();
        const stack: RegistryId[] = [];

        for (const id of touchedIds) {
            if (!reachable.has(id)) {
                reachable.add(id);
                stack.push(id);
            }
        }

        while (stack.length > 0) {
            const curr = stack.pop()!;
            const nextList = dependents.get(curr);
            if (!nextList) continue;
            for (const nextId of nextList) {
                if (!reachable.has(nextId)) {
                    reachable.add(nextId);
                    stack.push(nextId);
                }
            }
        }

        return order.filter(desc => desc.scope === "world" && reachable.has(desc.id));
    }
}

/** Default engine-wide registry catalog. */
export const registryCatalog = new RegistryCatalog();
