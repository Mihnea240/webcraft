import { Float16, Struct } from "bitpacker";

/**
 * 12-byte binary AABB record (`6 x Float16`) used by SelectionBoxComponent (perm[5])
 * and individual boxes of CollisionBoxComponent (perm[4]).
 */
export const AABBStruct = new Struct({
    min_x: new Float16(),
    min_y: new Float16(),
    min_z: new Float16(),
    max_x: new Float16(),
    max_y: new Float16(),
    max_z: new Float16(),
});
