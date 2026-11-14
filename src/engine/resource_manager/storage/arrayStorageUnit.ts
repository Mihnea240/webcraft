import { StorageUnit } from "./storageUnit";

export class ArrayStorageUnit<ElementType, MetaType = void> implements StorageUnit<ElementType, MetaType> {
    public readonly data: ElementType[] = [];
    public readonly metadata: MetaType[] = [];

    constructor(_initialSize: number = 0, public useMetadata: boolean = true) {}

    public get(id: number): ElementType {
        return this.data[id];
    }

    public set(id: number, value: Partial<ElementType> | ElementType) {
        if (this.data[id] && typeof this.data[id] === "object" && !Array.isArray(this.data[id])) {
            // Apply partial updates if the object already exists
            Object.assign(this.data[id] as any, value);
        } else {
            this.data[id] = value as ElementType;
        }
    }

    public getMeta(id: number): MetaType | undefined {
        return this.useMetadata ? this.metadata[id] : undefined;
    }

    public setMeta(id: number, value: MetaType) {
        if (this.useMetadata) {
            this.metadata[id] = value;
        }
    }

    /** Number of logically stored items */
    public get size(): number {
        return this.data.length;
    }

    /** Capacity is unbounded for in-memory JS array */
    public get capacity(): number {
        return Infinity;
    }

    public writePointer(): number {
        return this.data.length;
    }

    public add(value?: Partial<ElementType> | ElementType, meta?: MetaType): number {
        const id = this.data.length;
        this.data.push(value as ElementType);
        if (this.useMetadata && meta !== undefined) {
            this.metadata[id] = meta;
        }
        return id;
    }

    public remove(id: number): void {
        if (id < 0 || id >= this.data.length) return;

        const lastId = this.data.length - 1;

        if (id < lastId) {
            this.data[id] = this.data[lastId];
            if (this.useMetadata) {
                this.metadata[id] = this.metadata[lastId];
            }
        }

        this.data.pop();
        if (this.useMetadata) {
            this.metadata.pop();
        }
    }
}
