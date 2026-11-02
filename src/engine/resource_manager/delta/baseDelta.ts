export abstract class BaseRegistryDelta<KeyType = string> {
    public abstract readonly registryKey: string;
    public startPointer: number = 0;
    public length: number = 0;
    public mappings: [KeyType, number][] = [];

    /**
     * Polymorphic method: returns all transferable ArrayBuffers for worker postMessage.
     */
    public abstract getTransferables(): ArrayBuffer[];

    /**
     * Applies this delta proxy to the target registry on the main thread.
     */
    public abstract apply(targetRegistry: any): number;

    /**
     * Plain object serialization for IndexedDB caching (structured clone).
     */
    public abstract toCacheRecord(): any;

    /**
     * Hydrates state from a cached record.
     */
    public abstract fromCacheRecord(record: any): void;
}

