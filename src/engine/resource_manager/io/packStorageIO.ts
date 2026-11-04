import { ArrayStorageUnit } from "../../registry/arrayStorageUnit";
import { BufferStorageUnit } from "../../registry/bufferStorageUnit";
import { StorageUnit } from "../../registry/storageUnit";
import { VariableBufferStorageUnit } from "../../registry/variableBufferStorageUnit";
import { ResourceRegistry } from "../registry/resourceRegistry";

export type Constructor<T = any> = abstract new (...args: any[]) => T;

export interface StorageSlice<MetaType = unknown> {
    count: number;
    buffer?: ArrayBuffer;
    items?: unknown[];
    metadata?: MetaType[];
    transferables?: ArrayBuffer[];
}

export interface RegistryDeltaRecord<KeyType = unknown, MetaType = unknown, VolatileType = unknown> {
    registryName: string;
    slice: StorageSlice<MetaType>;
    mappings: [KeyType, number][];
    volatileEntries: VolatileType[];
}

export interface StorageIOHandler<S extends StorageUnit<any, any>> {
    extract(storage: S, start: number, count: number): StorageSlice;
    apply(storage: S, slice: StorageSlice): void;
}

export class PackStorageIO {
    private static readonly handlers = new Map<Constructor<StorageUnit<any, any>>, StorageIOHandler<any>>();

    /** Registers an IO handler for a specific StorageUnit class constructor. */
    static registerHandler<S extends StorageUnit<any, any>>(
        ctor: Constructor<S>,
        handler: StorageIOHandler<S>
    ): void {
        this.handlers.set(ctor, handler);
    }

    /** Extracts a 0-based slice + rebased mappings + opaque volatileEntries from a registry. */
    static extractRecord<E, M, K, V>(
        registry: ResourceRegistry<E, M, K, V>
    ): RegistryDeltaRecord<K, M, V> {
        const handler = this.handlers.get(registry.storage.constructor as Constructor);
        if (!handler) {
            throw new Error(`No StorageIOHandler registered for ${registry.storage.constructor.name}`);
        }

        const sliceStart = registry.sliceStart;
        const sliceCount = registry.storage.writePointer() - sliceStart;
        const mappings: [K, number][] = [];
        for (const [key, id] of registry.keyToIdMap) {
            if (id >= sliceStart) {
                mappings.push([key, id - sliceStart]);
            }
        }

        return {
            registryName: registry.registryName,
            slice: handler.extract(registry.storage, sliceStart, sliceCount) as StorageSlice<M>,
            mappings,
            volatileEntries: registry.volatileEntries
        };
    }

    /** Appends a RegistryDeltaRecord onto a target `ResourceRegistry`. */
    static applyRecord<E, M, K, V>(
        registry: ResourceRegistry<E, M, K, V>,
        record: RegistryDeltaRecord<K, M, V>
    ): number {
        const handler = this.handlers.get(registry.storage.constructor as Constructor);
        if (!handler) {
            throw new Error(`No StorageIOHandler registered for ${registry.storage.constructor.name}`);
        }

        const baseId = registry.storage.writePointer();
        registry.sliceStart = baseId;
        registry.sliceCount = record.slice.count;

        handler.apply(registry.storage, record.slice);

        for (const [key, localOffset] of record.mappings) {
            registry.keyToIdMap.set(key, baseId + localOffset);
        }
        if (record.volatileEntries && record.volatileEntries.length > 0) {
            registry.volatileEntries = [...record.volatileEntries];
        }
        return baseId;
    }
}

// --- Built-in StorageUnit IO Handlers ---

PackStorageIO.registerHandler(BufferStorageUnit, {
    extract(storage: BufferStorageUnit<any, any>, start: number, count: number): StorageSlice {
        const stride = storage.elementStride;
        const byteOffset = start * stride;
        const byteLength = count * stride;
        const buffer = byteLength > 0 ? storage.buffer.slice(byteOffset, byteOffset + byteLength) : undefined;
        const metadata = storage.useMetadata && storage.metadataTable.length > start
            ? storage.metadataTable.slice(start, start + count)
            : undefined;

        return {
            count,
            buffer,
            metadata,
            transferables: buffer ? [buffer] : []
        };
    },
    apply(storage: BufferStorageUnit<any, any>, slice: StorageSlice): void {
        const targetBase = storage.writePointer();
        const stride = storage.elementStride;

        if (slice.buffer && slice.buffer.byteLength > 0 && slice.count > 0) {
            const requiredBytes = (targetBase + slice.count) * stride;
            if (requiredBytes > storage.buffer.byteLength) {
                let nextSize = storage.buffer.byteLength * 2;
                while (nextSize < requiredBytes) {
                    nextSize *= 2;
                }
                storage.resizeBuffer(nextSize);
            }

            new Uint8Array(storage.buffer, targetBase * stride, slice.count * stride)
                .set(new Uint8Array(slice.buffer, 0, slice.count * stride));
            storage.allocatedLength += slice.count;
        }

        if (storage.useMetadata && slice.metadata) {
            for (let i = 0; i < slice.metadata.length; i++) {
                if (slice.metadata[i] !== undefined) {
                    storage.setMeta(targetBase + i, slice.metadata[i]);
                }
            }
        }
    }
});

PackStorageIO.registerHandler(VariableBufferStorageUnit, {
    extract(storage: VariableBufferStorageUnit<any, any>, start: number, count: number): StorageSlice {
        const bpe = storage.bytesPerElement;
        const byteOffset = start * bpe;
        const byteLength = count * bpe;
        const buffer = byteLength > 0 ? storage.buffer.slice(byteOffset, byteOffset + byteLength) : undefined;
        const metadata = storage.useMetadata && storage.metadataTable.length > start
            ? storage.metadataTable.slice(start, start + count)
            : undefined;

        return {
            count,
            buffer,
            metadata,
            transferables: buffer ? [buffer] : []
        };
    },
    apply(storage: VariableBufferStorageUnit<any, any>, slice: StorageSlice): void {
        const targetBase = storage.writePointer();
        const bpe = storage.bytesPerElement;

        if (slice.buffer && slice.buffer.byteLength > 0 && slice.count > 0) {
            storage.ensureCapacity(targetBase + slice.count);
            new Uint8Array(storage.buffer, targetBase * bpe, slice.count * bpe)
                .set(new Uint8Array(slice.buffer, 0, slice.count * bpe));
            storage.allocatedLength += slice.count;
        }

        if (storage.useMetadata && slice.metadata) {
            for (let i = 0; i < slice.metadata.length; i++) {
                if (slice.metadata[i] !== undefined) {
                    storage.setMeta(targetBase + i, slice.metadata[i]);
                }
            }
        }
    }
});

PackStorageIO.registerHandler(ArrayStorageUnit, {
    extract(storage: ArrayStorageUnit<any, any>, start: number, count: number): StorageSlice {
        const items = count > 0 ? storage.data.slice(start, start + count) : [];
        const metadata = storage.useMetadata && storage.metadata.length > start
            ? storage.metadata.slice(start, start + count)
            : undefined;

        return {
            count,
            items,
            metadata,
            transferables: []
        };
    },
    apply(storage: ArrayStorageUnit<any, any>, slice: StorageSlice): void {
        if (slice.items && slice.items.length > 0) {
            for (let i = 0; i < slice.items.length; i++) {
                const meta = storage.useMetadata && slice.metadata ? slice.metadata[i] : undefined;
                storage.add(slice.items[i], meta);
            }
        }
    }
});
