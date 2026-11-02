import { BaseRegistryDelta } from "./baseDelta";
import { StandardRegistryDelta } from "./standardDelta";
import { AtlasDelta } from "./atlasDelta";
import { AtlasTileDelta } from "./atlasTileDelta";

export * from "./baseDelta";
export * from "./standardDelta";
export * from "./atlasDelta";
export * from "./atlasTileDelta";

export function restoreDeltaFromCacheRecord(record: any): BaseRegistryDelta {
    let delta: BaseRegistryDelta;
    switch (record.type) {
        case "atlas":
            delta = new AtlasDelta();
            break;
        case "atlasTile":
            delta = new AtlasTileDelta();
            break;
        case "standard":
        default:
            delta = new StandardRegistryDelta(record.registryKey);
            break;
    }
    delta.fromCacheRecord(record);
    return delta;
}

