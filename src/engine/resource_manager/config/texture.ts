import { TextureStruct } from "../packing_schemas/rp";


export const Texture = {
    
    initialDescriptorCount: 4096,
    
    get initialSize() {
        return this.initialDescriptorCount * TextureStruct.bucketStride * 4;
    }
}