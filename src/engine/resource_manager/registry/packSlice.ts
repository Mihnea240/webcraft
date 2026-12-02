import { AllocationSpan } from "../allocators";
import { RegistryId } from "./registryDescriptor";

export type PackId = string; // canonical "${url}#${hash}"

export interface PackHandle {
    readonly packId: PackId;
    readonly url: string;
    readonly format: "bedrock" | "java" | "hybrid";
}

export interface PackStackSlot {
    readonly url: string;
    packId?: PackId;
    handle?: PackHandle;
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
    readonly handle: PackHandle;
    activeWorldRefCount: number;
    resident: boolean;
    lastActiveTimestamp: number;

    /** Bucket 2 unlinked raw templates carried by this pack, keyed by RegistryId. */
    readonly templates: Map<RegistryId, unknown[]>;

    /** Which RegistryIds this pack actually modified (for fast DAG diffing & cleanup). */
    readonly touchedRegistries: Set<RegistryId>;

    /** Normalized symbol keys touched per RegistryId (for dirty-symbol diffing). */
    readonly touchedSymbols: Map<RegistryId, Set<string>>;
}
