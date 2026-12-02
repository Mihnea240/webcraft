import { popcount32 } from "@engine/utils/popcount";

/**
 * Fixed static header slots (`perm[0..5]`) present on every binary BlockPermutation.
 * Index 0 in each component registry is reserved for the implicit Bedrock default.
 */
export const enum StaticComponentSlot {
    GEOMETRY = 0,
    MATERIAL_INSTANCES = 1,
    TRANSFORMATION = 2,
    LIGHT = 3,
    COLLISION_BOX = 4,
    SELECTION_BOX = 5,
}

export const STATIC_COMPONENT_COUNT = 6;
export const STATIC_COMPONENT_HEADER_MASK = 0b0011_1111;

export interface ComponentMaskLayout {
    readonly masks: Uint32Array;
    readonly prefixPopCount: Uint8Array;
    readonly totalSlots: number;
}

/**
 * Compiles a BlockType's bitmask + prefix-popcount layout from the set of component
 * slot IDs it can possess. Always sets bits `0..5` so static slots `perm[0..5]` and
 * sparse tail slots `perm[6+]` share a single unified indexing invariant.
 */
export function buildComponentMaskLayout(componentSlotIds: Iterable<number>): ComponentMaskLayout {
    let maxMaskIdx = 0;
    for (const slotId of componentSlotIds) {
        const maskIdx = slotId >> 5;
        if (maskIdx > maxMaskIdx) maxMaskIdx = maskIdx;
    }

    const masks = new Uint32Array(maxMaskIdx + 1);
    masks[0] = STATIC_COMPONENT_HEADER_MASK;

    for (const slotId of componentSlotIds) {
        if (slotId < 0) continue;
        masks[slotId >> 5] |= 1 << (slotId & 31);
    }

    const prefixPopCount = new Uint8Array(masks.length);
    let acc = 0;
    for (let i = 0; i < masks.length; i++) {
        prefixPopCount[i] = acc;
        acc += popcount32(masks[i]);
    }

    return { masks, prefixPopCount, totalSlots: acc };
}

/**
 * Returns the dense index inside a permutation's `Uint16Array` for `componentSlotId`,
 * or `-1` if the block type does not include that component.
 */
export function getComponentDenseIndex(
    masks: ArrayLike<number>,
    prefixPopCount: ArrayLike<number>,
    componentSlotId: number
): number {
    if (componentSlotId < STATIC_COMPONENT_COUNT) {
        return componentSlotId;
    }
    const maskIdx = componentSlotId >> 5;
    const maskBit = 1 << (componentSlotId & 31);
    if (maskIdx >= masks.length || (masks[maskIdx] & maskBit) === 0) {
        return -1;
    }
    return prefixPopCount[maskIdx] + popcount32(masks[maskIdx] & (maskBit - 1));
}
