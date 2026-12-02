import { AllocationSpan } from "../allocators";
import { RegistryId } from "./registryDescriptor";

export type PackId = string;

export interface PackStackSlot {
    readonly packId: PackId;
    readonly url: string;
    enabled: boolean;
}

/**
 * Companion slice stored in `AssetContext.packSlices[registryId].get(packId)`.
 * Records the spans and symbol mappings owned by a single pack in that registry.
 */
export interface PackSlice {
    readonly spans: AllocationSpan[];
    readonly keyToId: Map<string, number>;
}

/**
 * Lightweight metadata + Bucket 2 raw templates for a pack loaded in an AssetContext.
 */
export interface LoadedPack {
    readonly packId: PackId;
    readonly url: string;
    activeWorldRefCount: number;
    resident: boolean;
    lastActiveTimestamp: number;

    /** Bucket 2 unlinked raw templates carried by this pack, keyed by RegistryId. */
    readonly templates: Map<RegistryId, unknown[]>;

    /** Which RegistryIds this pack defines entries or templates for (for DAG diffing & cleanup). */
    readonly definedRegistries: Set<RegistryId>;
}
