import { Struct, Uint8 } from "bitpacker";

/**
 * 1-byte TransformationComponent struct (stored in Uint8Array via TypedArrayStorageUnit).
 * Stores canonical discrete orientation code `0..23` written to `QuadStruct.placement`.
 */
export const TransformationComponentStruct = new Struct({
    placement: new Uint8(),
});
