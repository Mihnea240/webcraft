import { InferCPUType } from "bitpacker";
import { CubeStruct } from "@engine/resource_manager/packing_schemas/rp/cube";
import { BufferStorageUnit } from "../storage/bufferStorageUnit";
import { ResourceRegistry } from "../storage/resourceRegistry";

export type CubeGeometryDescriptor = InferCPUType<typeof CubeStruct>;
export type CubeGeometryMetadata = [string, string, string, string, string, string];

/**
 * Holds the flat GPU-bound cube geometry specifications for custom block models.
 */
export class CubeGeometryRegistry extends ResourceRegistry<CubeGeometryDescriptor, CubeGeometryMetadata> {
    public static override readonly registryName = "cubeGeometries";
    declare public readonly storage: BufferStorageUnit<typeof CubeStruct, CubeGeometryMetadata>;

    createStorageUnit(): BufferStorageUnit<typeof CubeStruct, CubeGeometryMetadata> {
        // Initial size of 4096 cubes, backed by BufferStorageUnit
        return new BufferStorageUnit(
            CubeStruct,
            4096,
        );
    }
}
