import { Struct, Uint16, Uint8 } from "bitpacker";

/**
 * 8-byte binary GeometryComponent record (perm[0]).
 * References world-resolved model/culling IDs with per-permutation visibility & UV lock masks.
 */
export const GeometryComponentStruct = new Struct({
    model_id: new Uint16(),
    culling_id: new Uint16(),
    culling_layer: new Uint8(),
    uv_lock_mask: new Uint8(),
    bone_visibility_mask: new Uint16(),
});
