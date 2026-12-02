import { SlotAllocator } from "../allocators";
import { StorageUnit } from "../storage";
import type { Registry } from "./registry";

export type RegistryId = number;
export type RegistryName = string;
export type RegistryScope = "context" | "world";

export type StorageKind =
    | "marker"
    | "fixed_buffer"
    | "variable_buffer"
    | "array"
    | "atlas_2d";

export type RemeshScope =
    | "none"
    | "chunk_mesh"
    | "biome_table"
    | "entity_render"
    | "item_mesh"
    | "particle"
    | "block_palette";

export interface RegistryDelta {
    readonly registryName: RegistryName;
    readonly count: number;
    readonly buffer?: ArrayBuffer;
    readonly items?: unknown[];
    readonly metadata?: unknown[];
    readonly mappings: [string, number][];
}

export interface GpuBufferHandler {
    onResize(newBuffer: ArrayBuffer): void;
    onWrite(startSlot: number, count: number): void;
}

export interface RegistryDescriptorInput<E = any, M = void> {
    readonly name: RegistryName;
    readonly scope: RegistryScope;
    readonly storageKind: StorageKind;
    readonly dependencies?: readonly RegistryName[];
    readonly remeshScope?: RemeshScope;
    readonly componentSlotId?: number;
    readonly reserveDefaultZero?: boolean;
    /** Optional value written to slot 0 when `reserveDefaultZero` is true (guarantees non-null default). */
    readonly createDefaultZero?: () => Partial<E> | E;

    createStorage: () => StorageUnit<E, M>;
    createAllocator: () => SlotAllocator;
    createRegistry?: (descriptor: RegistryDescriptor<E, M>) => Registry<E, M>;
    resolve?: (worldCtx: any, packs: readonly any[]) => void;
}

export interface RegistryDescriptor<E = any, M = void> extends RegistryDescriptorInput<E, M> {
    readonly id: RegistryId;
    readonly dependencies: readonly RegistryName[];
    readonly remeshScope: RemeshScope;
}
