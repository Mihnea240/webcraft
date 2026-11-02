import * as IDB from "idb";
import { BaseRegistryDelta, restoreDeltaFromCacheRecord } from "../delta";
import { ResourcePackData } from "../RP";

export interface CachedPackRecord {
    packUrl: string;
    metadata: ResourcePackData;
    timestamp: number;
    deltas: Record<string, any>;
}

export interface ResourcePackDatabase extends IDB.DBSchema {
    pack_deltas: {
        key: string;
        value: CachedPackRecord;
    };
}

export class PackCacheManager {
    private static dbPromise: Promise<IDB.IDBPDatabase<ResourcePackDatabase>> | null = null;

    private static getDB() {
        if (!this.dbPromise) {
            this.dbPromise = IDB.openDB<ResourcePackDatabase>("webcraft_resource_packs", 1, {
                upgrade(db) {
                    if (!db.objectStoreNames.contains("pack_deltas")) {
                        db.createObjectStore("pack_deltas");
                    }
                }
            });
        }
        return this.dbPromise;
    }

    public static async getPackDeltas(packUrl: string): Promise<{ metadata: ResourcePackData; deltas: Record<string, BaseRegistryDelta> } | undefined> {
        try {
            const db = await this.getDB();
            const record = await db.get("pack_deltas", packUrl);
            if (!record) return undefined;

            const restoredDeltas: Record<string, BaseRegistryDelta> = {};
            for (const [key, deltaRecord] of Object.entries(record.deltas)) {
                restoredDeltas[key] = restoreDeltaFromCacheRecord(deltaRecord);
            }

            return {
                metadata: record.metadata,
                deltas: restoredDeltas
            };
        } catch (err) {
            console.warn(`[PackCacheManager] Failed to read cache for ${packUrl}:`, err);
            return undefined;
        }
    }

    public static async savePackDeltas(
        packUrl: string,
        metadata: ResourcePackData,
        deltas: Record<string, BaseRegistryDelta>
    ): Promise<void> {
        try {
            const db = await this.getDB();
            const serializedDeltas: Record<string, any> = {};
            for (const [key, delta] of Object.entries(deltas)) {
                serializedDeltas[key] = delta.toCacheRecord();
            }

            const record: CachedPackRecord = {
                packUrl,
                metadata,
                timestamp: Date.now(),
                deltas: serializedDeltas
            };
            await db.put("pack_deltas", record, packUrl);
            console.log(`[PackCacheManager] Cached deltas for pack: ${packUrl}`);
        } catch (err) {
            console.warn(`[PackCacheManager] Failed to cache deltas for ${packUrl}:`, err);
        }
    }

    public static async clearCache(): Promise<void> {
        try {
            const db = await this.getDB();
            await db.clear("pack_deltas");
            console.log("[PackCacheManager] Resource pack cache cleared.");
        } catch (err) {
            console.warn("[PackCacheManager] Failed to clear cache:", err);
        }
    }
}
