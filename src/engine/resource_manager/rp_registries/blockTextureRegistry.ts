import { InferCPUType } from "bitpacker";
import { TextureStruct } from "@engine/resource_manager/packing_schemas/rp/texture";

export type BlockTextureDescriptor = InferCPUType<typeof TextureStruct>;
