import { Bit, Struct } from "bitpacker";

/**
 * 1-byte packed LightComponent struct (stored in Uint8Array via TypedArrayStorageUnit).
 * Packs `minecraft:light_emission` (0..15) and `minecraft:light_dampening` (0..15).
 */
export const LightComponentStruct = new Struct({
    emission: new Bit(4),
    dampening: new Bit(4),
});
