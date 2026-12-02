import * as Three from 'three/webgpu';
import { storage } from 'three/tsl';
import type { GpuBufferHandler } from '@engine/resource_manager/registry/registryDescriptor';

/**
 * Encapsulates a WebGPU StorageBufferAttribute paired with its TSL StorageBufferNode.
 * Implements GpuBufferHandler directly so Registries can push resize/write notifications
 * without an extra wrapper class or duplicate CPU buffer copies.
 */
export class StorageBufferBinding<T = any> implements GpuBufferHandler {
    public attribute: Three.StorageBufferAttribute;
    public node: Three.StorageBufferNode<T>;

    constructor(
        public readonly stride: number,
        public readonly tslType: any,
        initialCount: number = 1
    ) {
        this.attribute = new Three.StorageBufferAttribute(
            new Uint32Array(stride * initialCount),
            stride
        );
        this.node = storage(this.attribute, tslType, initialCount) as Three.StorageBufferNode<T>;
    }

    /**
     * Binds a binary ArrayBuffer (e.g. from a DynamicBinaryBuffer or registry) into this GPU storage buffer.
     * Updates the underlying TSL StorageBufferNode's value to reference the newly created attribute.
     */
    public setFromBuffer(buffer: ArrayBuffer, count?: number): void {
        const array = buffer.byteLength > 0
            ? new Uint32Array(buffer)
            : new Uint32Array(this.stride);
        const itemCount = count ?? Math.max(1, Math.floor(array.byteLength / (this.stride * 4)));

        this.attribute = new Three.StorageBufferAttribute(array, this.stride);
        if (this.node) {
            this.node.value = this.attribute;
        } else {
            this.node = storage(this.attribute, this.tslType, itemCount) as Three.StorageBufferNode<T>;
        }
    }

    /**
     * Copies a typed array or number array into the storage buffer attribute starting at offset,
     * and adds the range to updateRanges.
     */
    public setSubRange(offset: number, data: Uint32Array | number[]): void {
        this.attribute.set(data, offset);
        this.attribute.addUpdateRange(offset, data.length);
    }

    /**
     * Flags a range as updated without setting values (e.g. when backing array was modified directly).
     */
    public addUpdateRange(offset: number, count: number): void {
        this.attribute.addUpdateRange(offset, count);
    }

    /**
     * Marks the attribute as needing GPU upload on the next frame.
     */
    public commit(): void {
        this.attribute.needsUpdate = true;
    }

    /** GpuBufferHandler: rebind zero-copy view when backing ArrayBuffer resizes. */
    public onResize(newBuffer: ArrayBuffer): void {
        this.setFromBuffer(newBuffer);
    }

    /** GpuBufferHandler: mark written slot range dirty for partial GPU upload. */
    public onWrite(startSlot: number, count: number): void {
        this.addUpdateRange(startSlot * this.stride, count * this.stride);
        this.commit();
    }
}
