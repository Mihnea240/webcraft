import { ResourcePack } from "../RP";
import { PackStorageIO, RegistryDeltaRecord } from "./packStorageIO";


export interface ResourcePackDelta{
    registries: Record<string, RegistryDeltaRecord>;
    transferables: ArrayBuffer[];
}

export class ResourcePackIO  {
    static extractRecord(rp: ResourcePack) {
        
        const registries: Record<string, RegistryDeltaRecord> = {};
        const transferables: ArrayBuffer[] = [];

        for (const [ctor, registry] of rp.registries.entries()) {
            const record = PackStorageIO.extractRecord(registry);
            registries[record.registryName] = record;

            const transfarables = record.slice.transferables;
            if (transfarables) {
                transferables.push(...transfarables);                
            }
        }

        return { registries, transferables };
    }

    static applyRecord(rp: ResourcePack, delta: ResourcePackDelta) {

        for (const [registryName, record] of Object.entries(delta.registries)) {
            const registry = rp.getByName(registryName)!;
            PackStorageIO.applyRecord(registry, record);
        }
    }
}
