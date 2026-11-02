import { BaseRegistryDelta } from "../delta/baseDelta";

export interface PackedRegistryDelta {
    deltas: Record<string, BaseRegistryDelta>;
    buffers: ArrayBuffer[];
}

/**
 * Extracts transferable binary buffers from delta class proxies without any type checks.
 */
export function packDeltas(deltas: Record<string, BaseRegistryDelta>): PackedRegistryDelta {
    const buffers: ArrayBuffer[] = [];

    for (const delta of Object.values(deltas)) {
        buffers.push(...delta.getTransferables());
    }

    return { deltas, buffers };
}

/**
 * Applies delta class proxies directly to target registries.
 */
export function applyDeltas(
    registries: Record<string, any>,
    deltas: Record<string, BaseRegistryDelta>
): void {
    for (const [key, delta] of Object.entries(deltas)) {
        if (registries[key]) {
            delta.apply(registries[key]);
        }
    }
}
