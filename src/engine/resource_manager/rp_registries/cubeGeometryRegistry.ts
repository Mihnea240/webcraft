import { InferCPUType } from "bitpacker";
import { CubeStruct } from "@engine/resource_manager/packing_schemas/rp/cube";

export type CubeGeometryDescriptor = InferCPUType<typeof CubeStruct>;
export type CubeGeometryMetadata = [string, string, string, string, string, string];
