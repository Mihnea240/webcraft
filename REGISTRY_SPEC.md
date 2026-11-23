# ResourceRegistry, Multi-World Context & Asset Lifecycle Specification

> **Status:** Authoritative Target Architecture (supersedes draft `REGISTRY_SPEC.md` and in-place mutation sections of [`TECHNICAL_SPEC.md`](file:///home/mihnea/web/webcraft/TECHNICAL_SPEC.md) §5).
> **Scope:** Asset storage, allocators, two-bucket multi-world scoping (`<webcraft-context>` / `<webcraft-pack>` / `<webcraft-world>`), 50+ data-driven registries, instant pack toggling, runtime lazy evaluation, IndexedDB caching, and budget compaction.

---

## 1. Executive Architecture & Core Invariants

WebCraft separates **shared immutable asset storage (Bucket 1)** from **world-scoped foreign-key resolution (Bucket 2)** and **explicit DOM/GPU context ownership**:

1. **Zero Render-Time Overhead:** Terrain rendering executes strictly **1 primary pull + 2 parallel dependent SSBO pulls** per vertex (`vertexIndex -> QuadStruct -> {CubeStruct, TextureStruct}`) with **zero GPU override tables** and **zero per-world shader branching**.
2. **Parentless Pack Slices (No Intrusive `parent` Pointers):** Packs loaded into an `AssetContext` are immutable, parentless `PackSliceSet` objects. Each `World` holds an ordered `configuredStack: PackStackSlot[]` (deriving `activePackStack: PackHandle[]`). Two worlds sharing the same context can simultaneously mount `[Base, X, Y]` and `[Base, Y, X]` without mutating or corrupting each other.
3. **Instant Pack Toggling (Deactivate $\neq$ Evict):** Toggling a pack off disables its `PackStackSlot`, schedules an epoch-barriered `activeWorldRefCount` decrement, keeps its Bucket 1 slices and atlas rectangles resident in RAM/VRAM (`resident = true`, `missingSymbols.size === 0`), rebuilds only the affected world's Bucket 2 CPU tables, and remeshes only affected chunks (plus 6-connected neighbors when geometry/culling changes)—performing **zero texture decoding, zero bin-packing, and zero GPU texture uploads** in the non-compacted case.
4. **Data-Driven 50+ Registry Scaling:** All **61** registries (39+ Bedrock block components, custom components, biomes, entities, items, sounds, animations, render/animation controllers) are registered through a uniform `RegistryDescriptor` catalog and resolved by a single topological Bucket 2 engine.
5. **Chunk Palette Stability & Tombstones:** `Chunk.pallet` preserves canonical `(blockIdentifier, stateBits)` entries (persisted in `ChunkIDB`) as authoritative and re-links world-local `BlockDescriptor` / `WorldResolvedPermutation` references whenever the active stack changes or compaction reassigns IDs. If a pack defining placed custom blocks is deactivated, `worldBlockTypes` retains a **tombstone** `BlockDescriptor` (rendering an unknown-block fallback) rather than wiping chunk blocks to air.

### Ownership Hierarchy (`<webcraft-context>` vs `<webcraft-pack>` vs `<webcraft-world>`)

| Tier | Component / Class | Owns | Shared vs. Isolated |
| :--- | :--- | :--- | :--- |
| **Asset Context** | `<webcraft-context>` / `AssetContext` | `PackRegistry` (`loadedPacks`, refcounts), Bucket 1 shared `StorageUnit`s & allocators (`AtlasRectAllocator`, `SlabAllocator`, `FreeSlotAllocator`), `GPUResourceManager` (`cubes`, `textureDescriptors`, `terrainTexture` with interleaved color + MERS layers, shared `terrainTextureNode`, shared `indexBuffer`), `derivedTexturePool`, `materialSlotSymbols`, `PackIDB` handle. Handles `"request-asset-context"`. | **Shared** across all `<webcraft-world>` descendants in the same `<webcraft-context>`. **Completely isolated** between separate `<webcraft-context>` elements. |
| **Pack Stack Provider** | `<webcraft-pack>` / `PackStackController` | Declarative ordered pack URL list (`packs` attribute), discovers enclosing `<webcraft-context>` via `"request-asset-context"`, handles `"request-pack-stack"` for descendant worlds, orchestrates `addPack` / `removePack` / `togglePack` / `reorderPacks`. | **Scoped** to its DOM subtree (never global `document` listeners). |
| **World Instance** | `<webcraft-world>` / `World` | `configuredStack: PackStackSlot[]` (`activePackStack`), `WorldRegistryContext` (Bucket 2 tables, `worldBlockTypes`, `worldPermutations`, derived `CubeStruct` slab handles, `heldDerivedTexRefCounts`, `chunkNWayRefs`, `pendingReclaim` epoch barriers), `WorldGpuResourceManager` (`quads`, `chunks`, `biomeGrids`), `ChunkManager`, `Chunk.pallet`s. | **Isolated per `World`**. |

---

## 2. Layer Separation of Responsibilities

| Layer | Responsibility | Prohibited Coupling |
| :--- | :--- | :--- |
| **1. `StorageUnit<E, M>`** | Pure typed/array data & optional 1:1 CPU metadata (`get`, `set`, `getMeta`, `setMeta`, `add`, `copySlot`, `popSlot`, `swapAndPop`, `writePointer`, `onResize`). | No string keys, pack chains, allocators, workers, or IDB. |
| **2. Allocators** | `FreeSlotAllocator` (1-slot free stack), `SlabAllocator` (contiguous variable-size spans with boundary-tag coalescing for `CubeStruct`s & variable buffers), `AtlasRectAllocator` (2D slot rectangles across layers with edge coalescing & empty-layer pinwheel reset). | No pack semantics, JSON parsing, or IDB. |
| **3. `AssetContext` & `PackSliceSet` (Bucket 1)** | Holds shared Bucket 1 `StorageUnit`s, pack-owned `AllocationSpan[]`s, immutable per-pack `keyToIdMap`s, `activeWorldRefCount` / `residentPinCount` / `epochPinCount`, `missingSymbols`, and `derivedTexturePool`. | No world-specific `packStack`, no in-place `volatileEntries` mutation, no `parent` pointers. |
| **4. `WorldRegistryContext` (Bucket 2)** | Holds the world's `configuredStack`, world-local `WorldBlockRegistry` (with tombstones), packed `WorldPermutationTable`, topological Bucket 2 FK tables, derived `CubeStruct` slab handles, `nWayCubeCache` + `chunkNWayRefs`, `EpochReclamationBarrier` (`pendingReclaim`), and `BlockPallet`-filtered dirty chunk emitter (with 6-neighbor geometry/culling expansion). | No duplicated Bucket 1 textures, raw models, atlas pixels, or pure physics components. |
| **5. `PackStorageIO` + `PackIDB`** | Worker compilation into 0-based `PackArchiveRecord` (Bucket 1 slices + Bucket 2 unlinked symbol definitions + Java `BlockStateVisualPatch`es), `useMers`-isolated IDB pixel/record persistence (`"${url}#${hash}#mers=${0\|1}"`), and 5-step compaction. | No cross-pack IDs or world-specific state baked into cached records. |

---

## 3. GPU Struct Contracts & Render-Path Verification

All terrain GPU buffers obey little-endian, low-to-high bitfield packing (`packMsbFirst: false`) and WGSL storage alignment rules.

### 3.1 `QuadStruct` (16 B, `vec4<u32>`, Per-World `WorldGpuResourceManager.quads`)

* **Word 0 (32 b):** `x` (`0..3`, 4 b), `y` (`4..7`, 4 b), `z` (`8..11`, 4 b), `tint_method` (`12..17`, 6 b, `0..63`), `uv_rotation` (`18..19`, 2 b, `0..3`), `face_dimming` (`20`, 1 b), `alpha_mask_tint` (`21`, 1 b), `normal` (`22..24`, 3 b, local `Face` `0..5`), `placement` (`25..29`, 5 b, `0..23`), `padding` (`30..31`, 2 b).
* **Word 1 (32 b):** `geometry_id` (`0..15`, `u16` FK $\to$ `GPUResourceManager.cubes`), `texture_id` (`16..31`, `u16` FK $\to$ `GPUResourceManager.textureDescriptors`).
* **Word 2 (32 b):** `corner[0].block_light` (`0..5`, 6 b), `corner[0].sky_light` (`6..11`, 6 b), `corner[1].block_light` (`12..17`, 6 b), `corner[1].sky_light` (`18..23`, 6 b), `corner_ao[0..3]` (`24..31`, 4×2 b).
* **Word 3 (32 b):** `corner[2].block_light` (`0..5`, 6 b), `corner[2].sky_light` (`6..11`, 6 b), `corner[3].block_light` (`12..17`, 6 b), `corner[3].sky_light` (`18..23`, 6 b), `random_offset_id` (`24..31`, 8 b).

> `ambient_occlusion` (`Bit(8)`) is **removed** from `QuadStruct` Word 3 and placed in `TextureStruct` Word 1 (`bits 24..31`). `uv_rotation` (`Bit(2)`) replaces `uv_transformation`.

### 3.2 `CubeStruct` (48 B, `array<vec4<u32>, 3>`, Context-Shared `GPUResourceManager.cubes`)

* **Bytes `0..3`:** `rotation` (`Uint32` packed `4×Int8` quaternion; `0` = identity fast path).
* **Bytes `4..9`:** `offset` (`3×Float16`, `1/16` voxel units).
* **Bytes `10..15`:** `scale` (`3×Float16`, `1/16` voxel units).
* **Bytes `16..39`:** `uvs[0..5]` (`6 × { u: u8, v: u8, w: i8, h: i8 }`), indexed directly by `QuadStruct.normal`.
* **Bytes `40..43`:** `texture_width` (`u8`), `texture_height` (`u8`), `inset` (`u8`), `uv_step_or_bone_id` (`u8`).
* **Bytes `44..47`:** WGSL `vec4` alignment padding.

### 3.3 `TextureStruct` (8 B, `uvec2`, Context-Shared `GPUResourceManager.textureDescriptors`)

| Word | Bits | Field | Encoding & Notes |
| :--- | :--- | :--- | :--- |
| **0** | `0..7` | `atlas_u` (8 b) | Slot X (`0..255`, covers up to 4096 px layer at 16 px/slot; `px = atlas_u * 16 + 8`). |
| **0** | `8..15` | `atlas_v` (8 b) | Slot Y (`0..255`). |
| **0** | `16..21` | `atlas_w` (6 b) | Atlas layer (`0..63`; when `useMers = true`, `atlas_w` is even `0..62` and paired MERS sits at `atlas_w + 1` inside `GPUResourceManager.terrainTexture`, capping at 32 color + 32 MERS layers). |
| **0** | `22..27` | `tile_width` (6 b) | **Fixed encoding:** `(px >> 4) - 1` (`0..63` $\to$ `16..1024 px`; shader decodes `(tile_width + 1u) << 4u`). Parse-time guard enforces `px >= 16 && px <= 1024 && (px & 15) === 0`. |
| **0** | `28..31` | `reserved` (4 b) | `0`. |
| **1** | `0..5` | `tile_height` (6 b) | **Fixed encoding:** `(px >> 4) - 1` (`0..63` $\to$ `16..1024 px`; shader decodes `(tile_height + 1u) << 4u`). Parse-time guard enforces `px >= 16 && px <= 1024 && (px & 15) === 0`. |
| **1** | `6` | `blend_frames` (1 b) | Flipbook frame interpolation flag. |
| **1** | `7` | `reserved` (1 b) | `0`. |
| **1** | `8..15` | `a_frame_cnt` (8 b) | Rename `a_framae_cnt` $\to$ `a_frame_cnt`. `0` or `1` = static. |
| **1** | `16..23` | `a_speed` (8 b) | Ticks per frame. |
| **1** | `24..31` | `ambient_occlusion` (8 b) | Quantized `u8`: `clamp(round(ao * 25), 0, 255)` (`0.0` $\to$ `0`, default `1.0` $\to$ `25` exact, `10.0` $\to$ `250` exact; shader decodes `f32(ao) * 0.04`). |

### 3.4 `ChunkDataStruct` (16 B, `vec4<u32>`, Per-World `WorldGpuResourceManager.chunks`)

* **Bytes `0..11`:** `x: i32, y: i32, z: i32` (chunk coordinates).
* **Bytes `12..15` (`biome_data: u32`):** Explicit 4th `u32` member ensuring strict 16 B WGSL stride (`bit 31 = isGrid`; `0` $\to$ `bits 0..30 = biomeId`, `1` $\to$ `bits 0..30 = biomeGridOffset` into `216 B` `6×6×6 u8` grid).

### 3.5 Render-Path SSBO Pull Verification (R2)

In `createTerrainMaterial` (`main.tsl.ts`):
1. **Primary pull:** `quad = quadsStorageNode[quadOffsetUniform + (vertexIndex >> 2)]` (16 B).
2. **Dependent pull 2a (parallel):** `cube = cubesStorageNode[quad.geometry_id]` (48 B).
3. **Dependent pull 2b (parallel):** `tex = texturesStorageNode[quad.texture_id]` (8 B).
4. **Optional biome lookup (only when `quad.tint_method != 0`):** `chunk = chunksStorageNode[chunkOffsetUniform]` (non-dependent on `quad`, uniform per draw) $\to$ `biomeColorTable` (L1 resident).

**Result:** Dependent SSBO pointer-chase depth remains strictly **2** (`QuadStruct -> {CubeStruct, TextureStruct}`), with **0 GPU override tables**, **0 extra vertex pulls**, and **0 multi-world shader differences** (derived `CubeStruct` slabs and derived `TextureStruct` AO slots live directly in the context's shared `cubes` and `textureDescriptors` SSBOs at disjoint IDs).

---

## 4. Storage Contracts & Allocators

### 4.1 `StorageUnit<ElementType, MetaType>`

`StorageUnit` retains its pure data contract (`useMetadata`, `size`, `capacity`, `get`, `set`, `getMeta`, `setMeta`, `writePointer`, `add`, `onResize`) and standardizes optional slot-level primitives required by Bucket 1/2 allocators:

```ts
export interface StorageUnit<ElementType, MetaType = void> {
    readonly useMetadata: boolean;
    readonly size: number;
    readonly capacity?: number;

    get(id: number): ElementType;
    set(id: number, value: Partial<ElementType> | ElementType): void;
    getMeta(id: number): MetaType | undefined;
    setMeta(id: number, value: MetaType): void;

    writePointer(): number;
    add(value?: Partial<ElementType> | ElementType, meta?: MetaType): number;

    /** Fixed-stride slot utilities (implemented by BufferStorageUnit & ArrayStorageUnit). */
    ensureSlotCapacity?(requiredCount: number): void;
    copySlot?(fromId: number, toId: number): void;
    clearSlot?(id: number): void;
    reset?(): void;

    onResize?: (newBuffer: ArrayBuffer) => void;
}
```

### 4.2 `FreeSlotAllocator` (1-Slot Fixed Resources)

Used by `BlockTextureRegistry` (`u16` max `65536`), `BlockModelRegistry`, and Bucket 2 `BufferStorageUnit`s.

```ts
export class FreeSlotAllocator {
    private freeStack: number[] = [];
    public highWaterMark = 0;

    constructor(public readonly maxSlots: number) {}

    public alloc(): number {
        if (this.freeStack.length > 0) {
            return this.freeStack.pop()!;
        }
        if (this.highWaterMark >= this.maxSlots) {
            throw new ResourceBudgetExceededError("slot_id", this.maxSlots, this.highWaterMark + 1);
        }
        return this.highWaterMark++;
    }

    public free(id: number): void {
        if (id === this.highWaterMark - 1) {
            this.highWaterMark--;
            return;
        }
        this.freeStack.push(id);
    }

    public get liveCount(): number {
        return this.highWaterMark - this.freeStack.length;
    }

    public reset(): void {
        this.freeStack.length = 0;
        this.highWaterMark = 0;
    }
}
```

* **Complexity:** `alloc()` and `free()` are **$O(1)$**.

### 4.3 `SlabAllocator` (Contiguous Variable-Size Spans: `CubeStruct` & `VariableBufferStorageUnit`)

`SlabAllocator` manages contiguous spans with **exact small-size buckets (`1..32`) + power-of-two large-size buckets (`33..65536`) + boundary-tag maps** for **$O(1)$ amortized non-LIFO coalescing** with zero external fragmentation drift. It is assigned to:
1. **`CubeGeometryRegistry` (`maxSlots = 65536`):** Bucket 1 static `.geo.json` model slabs and Bucket 2 derived `CubeStruct` slabs (`48 B` slots).
2. **Bucket 1 `VariableBufferStorageUnit`s (`collision_box`, `tags`):** Manages typed-word spans (`1 + 6N` `u16` words for `collision_box`; `1 + N` `u16` words for `tags`), enforcing `u16` `65,536`-word bounds (or pairing with a `FreeSlotAllocator(65536)` `u32`-offset indirection table if aggregate Bucket 1 word count exceeds `65,536`).
3. **Bucket 2 `VariableBufferStorageUnit`s (`worldCtx.atlasTiles`, `worldCtx.bucket2Tables.get("minecraft:material_instances")`):** Performs a full dense reset (`storage.reset()` + `slabAllocator.reset()`) on Bucket 2 DAG rebuilds (`Flow 2`/`3`/`5`) and uses `SlabAllocator(65536)` for runtime lazy `BlockPermutation` additions (`Flow 4`), enforcing the `u16` `65,536`-word bound check (`perm[1] < 65536`) and triggering Bucket 2 dense compaction (or `FreeSlotAllocator` indirection) if runtime mutations exhaust `65,536` words.

```ts
export interface AllocationSpan {
    start: number;
    count: number;
}

export class SlabAllocator {
    /** Boundary maps for O(1) left/right neighbor coalescing. */
    private freeByStart = new Map<number, number>(); // start -> count
    private freeByEnd = new Map<number, number>();   // (start + count) -> start

    /** Exact size buckets for 1..32 cubes; log2 class buckets for >32 cubes. */
    private exactBuckets = new Map<number, Set<number>>();
    private largeBuckets: Set<number>[] = Array.from({ length: 12 }, () => new Set());
    public highWaterMark = 0;
    private freeSlotTotal = 0;

    constructor(public readonly maxSlots: number = 65536) {}

    public get liveCount(): number {
        return this.highWaterMark - this.freeSlotTotal;
    }

    public alloc(count: number): number {
        if (count <= 0) throw new Error(`Invalid slab count: ${count}`);
        const block = this.popBestFit(count);
        if (block !== undefined) {
            const { start, size } = block;
            this.removeFreeBlock(start, size);
            if (size > count) {
                this.insertFreeBlock(start + count, size - count);
            }
            return start;
        }
        if (this.highWaterMark + count > this.maxSlots) {
            throw new ResourceBudgetExceededError("geometry_id", this.maxSlots, this.highWaterMark + count);
        }
        const start = this.highWaterMark;
        this.highWaterMark += count;
        return start;
    }

    public free(start: number, count: number): void {
        if (count <= 0) return;
        let mergedStart = start;
        let mergedCount = count;

        const leftStart = this.freeByEnd.get(mergedStart);
        if (leftStart !== undefined) {
            const leftCount = this.freeByStart.get(leftStart)!;
            this.removeFreeBlock(leftStart, leftCount);
            mergedStart = leftStart;
            mergedCount += leftCount;
        }

        const rightCount = this.freeByStart.get(mergedStart + mergedCount);
        if (rightCount !== undefined) {
            this.removeFreeBlock(mergedStart + mergedCount, rightCount);
            mergedCount += rightCount;
        }

        if (mergedStart + mergedCount === this.highWaterMark) {
            this.highWaterMark = mergedStart;
            return;
        }
        this.insertFreeBlock(mergedStart, mergedCount);
    }

    private popBestFit(needed: number): { start: number; size: number } | undefined {
        if (needed <= 32) {
            const exact = this.exactBuckets.get(needed);
            if (exact && exact.size > 0) {
                const start = exact.values().next().value!;
                return { start, size: needed };
            }
            for (let s = needed + 1; s <= 32; s++) {
                const b = this.exactBuckets.get(s);
                if (b && b.size > 0) {
                    const start = b.values().next().value!;
                    return { start, size: s };
                }
            }
        }
        const minClass = Math.max(0, Math.floor(Math.log2(needed)) - 5);
        for (let c = minClass; c < this.largeBuckets.length; c++) {
            for (const start of this.largeBuckets[c]) {
                const size = this.freeByStart.get(start)!;
                if (size >= needed) return { start, size };
            }
        }
        return undefined;
    }

    private insertFreeBlock(start: number, count: number): void {
        this.freeByStart.set(start, count);
        this.freeByEnd.set(start + count, start);
        this.freeSlotTotal += count;
        if (count <= 32) {
            let bucket = this.exactBuckets.get(count);
            if (!bucket) { bucket = new Set(); this.exactBuckets.set(count, bucket); }
            bucket.add(start);
        } else {
            const cls = Math.min(this.largeBuckets.length - 1, Math.floor(Math.log2(count)) - 5);
            this.largeBuckets[cls].add(start);
        }
    }

    private removeFreeBlock(start: number, count: number): void {
        this.freeByStart.delete(start);
        this.freeByEnd.delete(start + count);
        this.freeSlotTotal -= count;
        if (count <= 32) {
            this.exactBuckets.get(count)?.delete(start);
        } else {
            const cls = Math.min(this.largeBuckets.length - 1, Math.floor(Math.log2(count)) - 5);
            this.largeBuckets[cls].delete(start);
        }
    }

    public reset(): void {
        this.freeByStart.clear();
        this.freeByEnd.clear();
        this.exactBuckets.clear();
        for (const b of this.largeBuckets) b.clear();
        this.highWaterMark = 0;
        this.freeSlotTotal = 0;
    }
}
```

### 4.4 `AtlasRectAllocator` (2D Slot-Rect Allocator Across Layers)

Manages `128 × 128` 16-px slot grids per layer (`2048 × 2048` px, 8 px border per side $\to$ `wSlots = ceil((pxW + 16) / 16)`).

```ts
export interface AtlasRect {
    layer: number; // color layer index (0..63; even when useMers=true)
    x: number;     // 0..127 slots
    y: number;     // 0..127 slots
    w: number;     // slots
    h: number;     // slots
}

export class AtlasRectAllocator {
    private layers: {
        usedRectCount: number;
        freeRects: { x: number; y: number; w: number; h: number }[];
    }[] = [];

    constructor(
        public readonly slotsPerAxis: number = 128,
        public readonly maxLayers: number = 64,
        public readonly useMers: boolean = false
    ) {}

    public get layerStride(): number { return this.useMers ? 2 : 1; }
    public get activeLayerCount(): number { return this.layers.length; }

    public allocRect(w: number, h: number): AtlasRect {
        if (w <= 0 || h <= 0 || w > this.slotsPerAxis || h > this.slotsPerAxis) {
            throw new Error(`Invalid atlas tile slot footprint ${w}x${h}`);
        }
        const step = this.layerStride;
        for (let layer = 0; layer < this.layers.length; layer += step) {
            const placed = this.tryPlaceInLayer(layer, w, h);
            if (placed) return placed;
        }
        // Allocate new layer (or color+MERS pair inside single terrainTexture)
        const newLayer = this.layers.length;
        if (newLayer + step > this.maxLayers) {
            throw new ResourceBudgetExceededError(
                "atlas_layers",
                this.maxLayers,
                newLayer + step
            );
        }
        for (let i = 0; i < step; i++) {
            this.layers.push({
                usedRectCount: 0,
                freeRects: i === 0 ? [{ x: 0, y: 0, w: this.slotsPerAxis, h: this.slotsPerAxis }] : []
            });
        }
        return this.tryPlaceInLayer(newLayer, w, h)!;
    }

    public freeRect(rect: AtlasRect): void {
        const layerObj = this.layers[rect.layer];
        if (!layerObj) return;
        layerObj.usedRectCount = Math.max(0, layerObj.usedRectCount - 1);
        if (layerObj.usedRectCount === 0) {
            // Reset pinwheel-fragmented empty layers to a single full-layer rect
            layerObj.freeRects = [{ x: 0, y: 0, w: this.slotsPerAxis, h: this.slotsPerAxis }];
            return;
        }
        layerObj.freeRects.push({ x: rect.x, y: rect.y, w: rect.w, h: rect.h });
        this.coalesceLayer(layerObj.freeRects);
    }

    private tryPlaceInLayer(layer: number, w: number, h: number): AtlasRect | undefined {
        const layerObj = this.layers[layer];
        const list = layerObj.freeRects;
        let bestIdx = -1;
        let bestScore = Infinity;
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (r.w >= w && r.h >= h) {
                const score = Math.min(r.w - w, r.h - h) * 1024 + Math.max(r.w - w, r.h - h);
                if (score < bestScore) { bestScore = score; bestIdx = i; }
            }
        }
        if (bestIdx === -1) return undefined;

        const chosen = list[bestIdx];
        list.splice(bestIdx, 1);
        layerObj.usedRectCount++;

        // Guillotine split choosing shorter leftover axis to minimize fragmentation
        const remW = chosen.w - w;
        const remH = chosen.h - h;
        if (remW > 0 && remH > 0) {
            if (chosen.w * remH >= remW * chosen.h) {
                list.push({ x: chosen.x + w, y: chosen.y, w: remW, h });
                list.push({ x: chosen.x, y: chosen.y + h, w: chosen.w, h: remH });
            } else {
                list.push({ x: chosen.x + w, y: chosen.y, w: remW, h: chosen.h });
                list.push({ x: chosen.x, y: chosen.y + h, w, h: remH });
            }
        } else if (remW > 0) {
            list.push({ x: chosen.x + w, y: chosen.y, w: remW, h: chosen.h });
        } else if (remH > 0) {
            list.push({ x: chosen.x, y: chosen.y + h, w: chosen.w, h: remH });
        }
        return { layer, x: chosen.x, y: chosen.y, w, h };
    }

    private coalesceLayer(list: { x: number; y: number; w: number; h: number }[]): void {
        let merged = true;
        while (merged) {
            merged = false;
            outer: for (let i = 0; i < list.length; i++) {
                for (let j = i + 1; j < list.length; j++) {
                    const a = list[i], b = list[j];
                    if (a.x === b.x && a.w === b.w && (a.y + a.h === b.y || b.y + b.h === a.y)) {
                        a.y = Math.min(a.y, b.y);
                        a.h += b.h;
                        list.splice(j, 1);
                        merged = true;
                        break outer;
                    }
                    if (a.y === b.y && a.h === b.h && (a.x + a.w === b.x || b.x + b.w === a.x)) {
                        a.x = Math.min(a.x, b.x);
                        a.w += b.w;
                        list.splice(j, 1);
                        merged = true;
                        break outer;
                    }
                }
            }
        }
    }

    public reset(): void { this.layers.length = 0; }
}
```

> Note: `AtlasBuilder.fits()` in `src/engine/utils/atlasBuilder.ts` (worker-side local packing) retains `x + width <= this.occupancy.x && y + height <= this.occupancy.y`. When `TextureMapper` extracts worker tiles, **per-tile** raw padded pixels (`(wSlots*16) × (hSlots*16)`, plus paired MERS pixels when `useMers = true`) are persisted in `PackIDB` and uploaded into the context `AtlasRegistry` using `AtlasRectAllocator` so unloading or compacting individual packs returns exact 2D rects and skips shadowed tiles without moving surviving packs.

---

## 5. Bucket 1: Parentless `PackSliceSet`, `AssetContext`, & Refcounting

### 5.1 Eliminating `parent` Pointers

`ResourcePack.parent` and `ResourceRegistry.parent` are **eliminated**. Instead:
1. `AssetContext` stores every loaded pack as an immutable, parentless `PackSliceSet` keyed by `packId = "${packUrl}#${contentHash}"`.
2. Each `PackSliceSet` owns **only** the `AllocationSpan[]`s, `AtlasRect[]`s, and `Bucket1RegistrySlice` symbol maps (`keyToIdMap: Map<string, number>`) allocated for that pack inside the context's shared Bucket 1 `StorageUnit`s.
3. Each `World` owns an ordered `configuredStack: PackStackSlot[]` (`index 0 = lowest/base`, `index length - 1 = highest priority override`) and derives `activePackStack: PackHandle[] = configuredStack.filter(s => s.enabled && s.handle).map(s => s.handle!)`. Resolution walks `activePackStack` from top to bottom (`for (let i = stack.length - 1; i >= 0; i--)`) in $O(\text{stack.length})$ (typically $2..8$ packs, $< 50\text{ ns}$).
4. **Out-of-order removal & reordering:** Removing pack `X` from World A (`[Base, X, Y]` $\to$ `[Base, Y]`) leaves World B (`[Base, Y, X]`) completely untouched because neither `X` nor `Y` holds any `parent` pointer. Toggling `X` off (`slot.enabled = false`) retains `X`'s exact priority slot and `packId` in `configuredStack` even if LRU later evicts `X` while disabled.

### 5.2 Core Data Structures (`AssetContext`, `PackStackSlot`, & `PackSliceSet`)

```ts
export type PackId = string; // canonical "${url}#${hash}"

export interface PackHandle {
    readonly packId: PackId;
    readonly url: string;
    readonly format: "bedrock" | "java" | "hybrid";
}

export interface PackStackSlot {
    readonly url: string;
    packId?: PackId;
    handle?: PackHandle;
    enabled: boolean;
}

export interface Bucket1RegistrySlice {
    /** Allocated spans inside the AssetContext's shared StorageUnit (if shared-buffer backed). */
    readonly spans: AllocationSpan[];
    /** Pack-local or context-physical symbol -> ID map (never walked via parent). */
    readonly keyToId: Map<string, number>;
    /** Optional pack-local template definitions for Bucket 2 FK registries (0-based within pack). */
    readonly rawTemplates?: unknown[];
}

export interface PackSliceSet {
    readonly handle: PackHandle;
    /** Number of worlds currently referencing this pack in their activePackStack. */
    activeWorldRefCount: number;
    /** Explicit keep-resident pin count (prevents Phase 1 LRU eviction while toggled off). */
    residentPinCount: number;
    /** Number of worlds whose in-flight Epoch Reclamation Barrier still references this pack's IDs. */
    epochPinCount: number;
    /** True while Bucket 1 slice metadata is mounted (false after full eviction/unload). */
    resident: boolean;
    /** Symbols ("${registryId}:${symbol}") omitted during Phase 2-3 partial compaction; rehydrated on exposure. */
    readonly missingSymbols: Set<string>;
    /** Deferred unload flag set by unloadPack() when activeWorldRefCount > 0 || epochPinCount > 0. */
    pendingUnload: boolean;
    /** Monotonic timestamp of last use (for LRU eviction when activeWorldRefCount === 0 && residentPinCount === 0). */
    lastActiveTimestamp: number;

    /** Registry slices keyed by RegistryId (uniform across all 61 registries). */
    readonly slices: Map<RegistryId, Bucket1RegistrySlice>;
    /** Allocated 2D atlas rects inside AssetContext's AtlasRegistry. */
    readonly atlasRects: { key: string; texId: number; rect: AtlasRect }[];
    /** Pure metadata: which RegistryIds this pack actually modified (used for fast toggle diffs). */
    readonly touchedRegistries: ReadonlySet<RegistryId>;
    /** Normalized symbol keys touched per RegistryId (for dirty-key diffing). */
    readonly touchedSymbols: ReadonlyMap<RegistryId, ReadonlySet<string>>;
}
```

### 5.3 Deactivate (Toggle-Off) vs. Evict / Unload Rules & Epoch Reclamation Barrier

| Operation | Trigger | `activeWorldRefCount` & `epochPinCount` | Bucket 1 Spans & Atlas Rects | GPU Texture Upload? |
| :--- | :--- | :--- | :--- | :--- |
| **Deactivate (Toggle Off)** | `world.togglePack(url, false)` / `removePack(url)` | Enqueues retired `PackHandle` in `worldCtx.pendingReclaim` (`epochPinCount++`); decrements `activeWorldRefCount` & `epochPinCount` **only when** `dirtyChunks.size === 0` clears the Epoch Reclamation Barrier. | **Kept resident** (`resident = true`, `missingSymbols.size === 0`). Zero allocator frees while active or barrier-pinned. | **None (0 ms).** |
| **Re-Activate (Toggle On)** | `world.togglePack(url, true)` / `addPack(url)` | Increments `activeWorldRefCount` by 1. | If `resident && missingSymbols.size === 0`, already resident at exact IDs/rects. If `missingSymbols.size > 0` (partial compaction), `rehydrateMissingSymbols()` restores only newly exposed missing symbols from `PackIDB`. | **None (0 ms)** when uncompacted; partial upload only for compacted-out exposed symbols. |
| **Explicit Unload / LRU Evict** | `context.unloadPack(packId)` or Phase 1 LRU (`activeWorldRefCount === 0 && residentPinCount === 0 && epochPinCount === 0`) | `unloadPack(packId)` clears `residentPinCount = 0`; if `activeWorldRefCount === 0 && epochPinCount === 0`, frees immediately; otherwise sets `pendingUnload = true` and executes automatically when both hit `0`. | Frees `spans` (`FreeSlotAllocator` / `SlabAllocator`), frees `atlasRects` (`AtlasRectAllocator`), clears `missingSymbols`, sets `resident = false` (archive remains in `PackIDB`). | **None** (surviving packs untouched). |

---

## 6. Scaling to 50+ Registries: Uniform `RegistryDescriptor` Catalog & DAG

Hardcoded 3-registry structures in `WorldRegistryContext` (`atlasTiles`, `geometryComponents`, `materialComponents`) and `PackArchiveRecord` (`tileDefs`, `geometryDefs`, `materialDefs`) are **replaced** by a uniform `RegistryDescriptor` catalog.

### 6.1 `RegistryDescriptor` Contract

```ts
export type RegistryId = string;

export type RegistryBucket = 1 | 2;

export type StorageKind =
    | "marker"          // bit in BlockType.masks only (0 data bytes)
    | "fixed_buffer"    // BufferStorageUnit<Struct>
    | "variable_buffer" // VariableBufferStorageUnit<TypedArray>
    | "array"           // ArrayStorageUnit<T>
    | "atlas_2d";       // DataArrayTexture + AtlasRectAllocator

export type RemeshScope =
    | "none"            // Audio, UI, loot, behavior-only
    | "chunk_mesh"      // Visual block geometry/materials/culling/light
    | "biome_table"     // Updates biomeColorTable SSBO only (0 chunk remeshes)
    | "entity_render"   // Re-binds entity models/animations
    | "item_mesh"       // Re-binds item icons/models (0 chunk remeshes)
    | "particle"        // Re-binds particle definitions (0 chunk remeshes)
    | "block_palette";  // Re-links Chunk.pallet BlockTypes/Permutations

export enum RemeshFlags {
    None = 0,
    MaterialOrTint = 1 << 0,      // Remesh matching chunks only
    GeometryOrCulling = 1 << 1,   // Remesh matching chunks AND 6-connected face-adjacent neighbors
}

export interface Bucket2Resolver<TOut = unknown> {
    resolveEntry(
        worldCtx: WorldRegistryContext,
        symbol: string,
        rawTemplate: unknown,
        packHandle: PackHandle
    ): TOut;
}

export interface RegistryDescriptor {
    readonly id: RegistryId;
    readonly bucket: RegistryBucket;
    readonly storageKind: StorageKind;
    /** Upstream RegistryIds whose changes require re-resolving this registry. */
    readonly dependencies: readonly RegistryId[];
    /** Invalidates only affected worlds' subsystems on change. */
    readonly remeshScope: RemeshScope;
    /** Optional binary component slot index (0..5 static header, 6..38 Bedrock, 39+ custom). */
    readonly componentSlotId?: number;
    /** Whether index 0 is reserved for the implicit Bedrock default. */
    readonly reserveDefaultZero?: boolean;
    /** Resolver strategy for Bucket 2 registries. */
    readonly resolver?: Bucket2Resolver;
}
```

### 6.2 Complete Catalog Taxonomy (50+ Registries)

| Category | Count | `bucket` | `storageKind` | `dependencies` | `remeshScope` | Examples |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Core Raw Assets** | 6 | `1` | `atlas_2d`, `fixed_buffer`, `array` | `[]` | `chunk_mesh` (via Bucket 2) | `atlasLayers`, `blockTextures` (`TextureStruct` 8 B), `cubeGeometries` (`CubeStruct` 48 B), `blockModels`, `cullingLayers`, `culling` |
| **Block Definitions & Java Overlays** | 2 | `1` | `array` | `[]` | `block_palette` | `blockTypes` (`BlockTypeDef`), `javaBlockstatePatches` (`BlockStateVisualPatch`) |
| **Resolved Visual & Biome Bucket 2** | 6 | `2` | `variable_buffer`, `fixed_buffer`, `array` | Upstream Bucket 1 / Bucket 2 | `chunk_mesh` / `biome_table` | `atlasTiles` ($\to$ `blockTextures`), `minecraft:geometry` ($\to$ `blockModels`, `culling`, `cullingLayers`, `nWayRules`, `transformation`), `minecraft:material_instances` ($\to$ `atlasTiles`, `minecraft:geometry`), `moldedCulling` ($\to$ `blockModels`, `culling`), `biomeColorTable` ($\to$ `colormaps`, `clientBiomes`), `worldPermutations` ($\to$ `blockTypes`, visual components) |
| **FK-Bearing Block Components** | 5 | `2` | `array` / `fixed_buffer` | `blockModels`, `atlasTiles`, `culling`, `cullingLayers`, `minecraft:material_instances`, `items`, `particles`, `sounds` | `chunk_mesh` (`embedded_visual`) / `item_mesh` (`item_visual`) / `particle` (`destruction_particles`) / `none` (`sound`, `instrument_sound`) | `minecraft:embedded_visual` (`chunk_mesh`; depends on `blockModels`, `atlasTiles`, `culling`, `cullingLayers`, `minecraft:material_instances`), `minecraft:item_visual` (`item_mesh`), `minecraft:destruction_particles` (`particle`), `minecraft:sound` (`none`), `minecraft:instrument_sound` (`none`) |
| **Marker Block Components** | 2 | `1` | `marker` | `[]` | `none` | `minecraft:replaceable`, `minecraft:flower_pottable` |
| **Fixed Binary Pure Block Components** | 17 | `1` | `fixed_buffer` (+ sparse `TransformationExtras`) | `[]` | `chunk_mesh` (`transformation` / `light` / `random_offset`) or `none` | Static: `transformation` (`1 B` `placement` fast path + sparse `TransformationDef` `{ translation, scale, rotation, rotationPivot }`), `light` (`light_emission` + `light_dampening`, 1 B at `perm[3]`), `selection_box` (`6×f16`). Cold: `map_color` (`u32`), `friction` (`f32`), `flammable` (`2×u8`), `movable` (`u8`), `support` (`u8`), `chest_obstruction` (`u8`), `precipitation_interactions` (`u8`), `entity_fall_on` (`f32`), `redstone_conductivity` (`u8`), `redstone_consumer` (`u8`), `redstone_producer` (`2×u8`), `tick` (`2×u16+u8`), `leashable` (`3×f16`), `random_offset` (`16 B`) |
| **Variable / Rule Pure Block Components** | 12 | `1` | `variable_buffer` / `array` | `[]` | `none` | `collision_box` (`1..N × 6×f16`), `tags` (`u16[]`), `connection_rule`, `placement_filter`, `liquid_detection`, `destructible_by_mining`, `destructible_by_explosion`, `display_name`, `crafting_table`, `loot`, `block_entity`, `custom_components` (plus unbounded addon `"ns:comp"` extensions) |
| **Non-Block World/Client Systems** | 11 | `1` / `2` | `array` / `fixed_buffer` | Upstream assets | `entity_render` / `none` | `biomes`, `clientBiomes`, `colormaps`, `entities` (Bucket 1 defs), `entityVisuals` (Bucket 2), `items`, `sounds`, `animations`, `animationControllers`, `renderControllers`, `particles` |

**Total:** **61 standardized registries** (`6 + 2 + 6 + 5 + 2 + 17 + 12 + 11 = 61`, covering all 39 Bedrock `Component1` fields + custom components + world/client asset domains) managed by a single `RegistryCatalog` instance with zero per-registry boilerplate properties on `WorldRegistryContext` or `PackArchiveRecord`.

### 6.3 Generic `PackArchiveRecord` & Topological Bucket 2 Engine

`PackArchiveRecord` replaces hardcoded fields with uniform maps indexed by `RegistryId`:

```ts
export interface PackArchiveRecord {
    readonly schemaVersion: number;
    readonly packId: PackId;
    readonly format: "bedrock" | "java" | "hybrid";
    readonly manifest: ResourcePackData;
    /** Binary pixel handles stored in PackIDB pixel store, keyed by normalized texture path. */
    readonly pixelHandles: Map<string, PixelBlobRef>;
    /** Uniform per-registry 0-based payloads (Bucket 1 slices + Bucket 2 raw symbol templates). */
    readonly payloads: Map<RegistryId, SerializedRegistryPayload>;
}
```

And `WorldRegistryContext` executes a single **Kahn-sorted topological pass** over `RegistryCatalog`:
1. Given `dirtyRegistries: Set<RegistryId>` (union of `pack.touchedRegistries` for all packs added/removed/reordered since last world sync), propagate reachability forward along `dependencies` edges in the static DAG ($O(V + E)$, $< 0.01\text{ ms}$).
2. Skip all Bucket 2 registries not in the reachable closure (e.g., an audio-only pack marks only `sounds` dirty $\to$ `chunk_mesh` registries never run!).
3. For each dirty Bucket 2 registry in topological order, invoke its `descriptor.resolver` (or dirty-symbol diffing), recording modified symbols in `dirtyKeysByRegistry: Map<RegistryId, Set<string>>` so downstream registries only re-resolve affected symbols.

---

## 7. Bucket 2: `WorldRegistryContext` Resolution & R4 Edge-Case Solutions

### 7.1 Bucket 1 vs. Bucket 2 ID-Space Consistency (No Dead Holes, Multi-Context Safe)

Because two worlds in the same `AssetContext` can load different subsets of packs, and two separate `AssetContext`s can load packs in different orders:

1. **Bucket 1 holds pack-local templates + context-shared pure data:**
   - Pure Bucket 1 components (`Light`, `CollisionBox`, `SelectionBox`, `Transformation`, `RandomOffset`, `Friction`, etc.) have **zero cross-pack FKs** and reside in `AssetContext`'s shared `StorageUnit`s. Pure variable-length Bucket 1 components (`collision_box`, `tags`) use `SlabAllocator(65536)` over shared `VariableBufferStorageUnit`s (enforcing the `u16` `65,536`-word bound or pairing with a `FreeSlotAllocator(65536)` indirection table). `transformation` keeps a `1 B` `placement` (`0..23`) fast path in `BufferStorageUnit` plus a sparse `TransformationExtras` table (`ArrayStorageUnit<TransformationDef>`) preserving full `translation`, `scale`, `rotation`, and `rotationPivot`.
   - FK-bearing Bucket 2 component definitions (`GeometryComponentDef`, `MaterialInstancesDef`, `EmbeddedVisualDef`, `ItemVisualDef`, `DestructionParticlesDef`, `TileDef`) are stored as immutable **templates** inside each `PackSliceSet.slices.get(regId).rawTemplates` (zero cross-pack integer IDs).
2. **Bucket 2 (`WorldRegistryContext`) owns dense, world-local tables:**
   - `worldBlockTypes`: `Map<string, WorldBlockTypeEntry>` assigning dense `worldTypeId: u16` (`1..65535`, `0` = air) plus `isTombstone: boolean` for every block identifier active in `activePackStack` or retained as a tombstone for loaded chunks.
   - `worldPermutations`: flat **packed typed-array table** (`permRows: Uint16Array` with fixed stride + overflow sparse `extraSlots: Uint16Array`, indexed by a compact `Uint32Array` open-addressed hash/index table mapping `BlockDescriptor -> rowIndex`, keeping RAM at **~80–120 KB/world** instead of ~300–500 KB of JS objects), where `BlockDescriptor = ((stateBits & 0xFFFF0000) | worldTypeId) >>> 0`.
   - `bucket2Tables: Map<RegistryId, StorageUnit<any>>`: dense `0`-based world-local `StorageUnit`s for each Bucket 2 registry (`atlasTiles`, `minecraft:geometry`, `minecraft:material_instances`, `minecraft:embedded_visual`, `minecraft:item_visual`, `minecraft:destruction_particles`, etc.). Bucket 2 `VariableBufferStorageUnit`s (`atlasTiles`, `minecraft:material_instances`) perform a **full dense reset** on Bucket 2 DAG rebuilds (`Flow 2`/`3`/`5`) and use `SlabAllocator(65536)` for runtime lazy permutation additions (`Flow 4`), enforcing the `u16` `65,536`-word cap on `perm[1]`.
   - Inside each permutation row (`Uint16Array` slice):
     - `perm[0]` (`GeometryComponent`), `perm[1]` (`MaterialInstancesComponent`), and FK-bearing `perm[6+]` slots hold **dense world-local IDs** into `worldCtx.bucket2Tables.get(regId)` — **zero dead ID holes** across packs/contexts!
     - `perm[2]` (`TransformationComponent` = `0..23` canonical `placement` or context ID), `perm[3]` (`Light`), `perm[4]` (`CollisionBox`), `perm[5]` (`SelectionBox`), and pure `perm[6+]` slots hold **context-shared Bucket 1 IDs** directly — **zero duplication per world**!

### 7.2 Variable-Size `MaterialInstances` on Model Overrides

When Pack B overrides `"geometry.chair"` (`BlockModel`) with a model having **more or reordered** named material slots (e.g., `["*"]` $\to$ `["wood", "trim", "glass", "*"]`):

1. **Context-Interned `MaterialSlotSymbol` (`u16`):**
   - `AssetContext` maintains `materialSlotSymbols: SymbolInterner` (`0 = "*"` / `"all"`, `1..6 = "up","down","north","south","east","west"`, `7+ = named slots`; typically `< 500` strings total, `< 10 KB`).
2. **Bucket 1 `BlockModel` Layout (Immutable):**
   - During worker/slice stitch, `BlockModel` interns every face material name into `usedSlotSymbols: Uint16Array` (sorted unique `MaterialSlotSymbol`s, length `K`) and stores `cubeFaceLocalMatSlot: Uint8Array` (`6` bytes per cube, values `0..K-1` indexing `usedSlotSymbols`).
3. **Bucket 1 `MaterialInstancesDef` (Keyed by Symbol & Pack Provenance):**
   - Stores `{ entries: Array<{ slotSymbolId: u16; tileKey: string; aoU8: u8; faceDimming: boolean; alphaMaskTint: boolean; tintMethod: u8; renderMethod: u8 }> }` in `PackSliceSet`, with provenance-qualified `matDefKey = "${packId}:${localMatDefId}"` so pack overrides never collide on local IDs.
4. **Bucket 2 Resolution Keyed by `(matDefKey, winningModelId)`:**
   - When `WorldRegistryContext` resolves a `BlockPermutation` using `(matDef, modelId)`:
     - Look up `("${packId}:${localMatDefId}", modelId)` in `worldCtx.materialInstanceCache`.
     - On miss: allocate `1 + 2 * K` `u16` words (`K = model.usedSlotSymbols.length`) via the `SlabAllocator(65536)` attached to `worldCtx.bucket2Tables.get("minecraft:material_instances")` (`VariableBufferStorageUnit<Uint16Array>`).
     - Write `K` at `matOffset`, then for `slotIdx = 0..K-1`, find `symbolId = model.usedSlotSymbols[slotIdx]` in `matDef` (fallback to `0` `"*"`), resolve `tileKey` $\to$ `worldAtlasTileId` (applying AO cloning if `aoU8 !== 25`), and write **both**:
       - `matArray[matOffset + 1 + slotIdx * 2] = resolvedTileId` (`u16`)
       - `matArray[matOffset + 2 + slotIdx * 2] = packedMatFlags` (`u16`: `tintMethod: 6b (0..5) | faceDimming: 1b (6) | alphaMaskTint: 1b (7) | renderMethod: 4b (8..11) | reserved: 4b (12..15)`).
     - Store `matOffset` (`< 65536`) in `perm[1]`. (If runtime lazy additions ever exhaust `65,536` words, trigger Bucket 2 dense table compaction or `FreeSlotAllocator(65536)` handle indirection.)
   - **Mesher Fast Path:**
     - `const base = perm[1] + 1 + model.cubeFaceLocalMatSlot[cubeIdx * 6 + face] * 2;`
     - `const tileId = matArray[base]; const flags = matArray[base + 1];`
     - **$O(1)$ two-element array read**, zero strings, zero `Map`s, preserves per-slot `tint_method`, `face_dimming`, `alpha_mask_tint`, and `renderMethod` pass routing, and is completely immune to arbitrary material-slot additions, deletions, or reorderings!

### 7.3 Weighted `AtlasTile` + `ambient_occlusion != 1.0` Overrides

1. **Shared Refcounted Derived `TextureStruct` Pool (`AssetContext.derivedTexturePool`):**
   - Keyed by `derivedKey = (baseTexId << 8) | aoU8` (`u32`, `aoU8 !== 25`).
   - Record: `{ derivedTexId: u16; refCount: number }`.
   - `WorldRegistryContext` tracks per-world local refcounts in `worldCtx.heldDerivedTexRefCounts: Map<number, number>` (counting how many world-local `atlasTiles` / `materialInstances` entries in this world use `derivedKey`).
   - When `WorldRegistryContext` acquires `(baseTexId, aoU8)`:
     - Increment `worldCtx.heldDerivedTexRefCounts` for `derivedKey`. Only on the `0 -> 1` transition in this world does it increment `AssetContext.derivedTexturePool`:
       - If present in `derivedTexturePool`, increment global `refCount`.
       - Else allocate `derivedTexId` from `BlockTextureRegistry`'s `FreeSlotAllocator`, `copySlot(baseTexId, derivedTexId)`, stamp `ambient_occlusion = aoU8`, mark dirty range on `GPUResourceManager.textureDescriptors` (with `StorageUnit.onResize -> GPUResourceManager.textureDescriptors.setFromBuffer(newBuffer)` if capacity grew), and insert with `refCount = 1`.
   - On world pack change / partial DAG rebuild: compute the new `nextDerivedTexRefCounts`. Keys dropping to `0` in this world are **NOT** released immediately; they are pushed into `worldCtx.pendingReclaim` for the current **Epoch Reclamation Barrier** and only decremented from `AssetContext.derivedTexturePool` (returning `0`-ref `derivedTexId`s to `FreeSlotAllocator`) once `dirtyChunks.size === 0` drains all stale `QuadStruct`s in VRAM. (On world destroy, all remaining keys are released immediately once the world stops rendering.)
2. **Weighted `AtlasTile` Cloning in Bucket 2 (`worldCtx.atlasTiles`):**
   - If the resolved `AtlasTile` is a single texture (`len === 1`: `[1, baseTexId]`), acquire `(baseTexId, aoU8)` $\to$ `clonedTexId` and allocate a world-local `AtlasTile` `[1, clonedTexId]` in `worldCtx.atlasTiles` (cached per world by `(baseTileKey, aoU8)`).
   - If the resolved `AtlasTile` is a weighted variation list (`len = 2N`: `[2N, texId0, w0, texId1, w1, ...]`), acquire **all $N$** `(texId_i, aoU8)` $\to$ `clonedTexId_i` and allocate a world-local derived `AtlasTile` `[2N, clonedTexId_0, w0, ..., clonedTexId_{N-1}, w_{N-1}]` in `worldCtx.atlasTiles`.
   - **Result:** `ChunkMesher.getTextureId(tileId, x, y, z)` runs the exact same uniform code path for single and weighted AO-overridden tiles.

### 7.4 Runtime Lazy `BlockType` / `BlockPermutation` Creation & Java `blockstates/*.json` Visual Overlays

1. **Compiled MoLang / State-Predicate `conditionEvaluator`:**
   - Replace the always-`false` stub in `permutations.ts` with a parse-time compiler in `BlockMapper`:
     - Compiles Bedrock condition strings (`q.block_state('minecraft:cardinal_direction') == 'north'`, `query.block_property(...)`, `&&`, `||`, `!`, `!=`, `==`) into a flat bytecode / closure `(stateBits: number) => boolean` reading bitfield slices directly via `BlockStates` masks/shifts (zero string parsing or `eval` at runtime!).
2. **Per-World Lazy Permutation Baking (`world.getBlockDescriptor` & `BlockDescriptorView.update`):**
   - `World.getBlockDescriptor(name, states)` resolves `worldTypeId = worldCtx.worldBlockTypes.get(name)`.
   - Reads the winning `BlockTypeDef` + any merged `BlockStateVisualPatch` from `activePackStack`, computes `stateBits = blockTypeDef.states.encode(states)` (enforcing `bitWidth <= 16`; throws explicit schema error if state fields exceed 16 bits), and forms `descriptor = ((stateBits & 0xFFFF0000) | worldTypeId) >>> 0`.
   - Checks `worldCtx.worldPermutations` index. On cache miss, evaluates compiled permutation rules in `worldCtx`, applies any winning Java `BlockStateVisualPatch` (and static `TransformationDef` baking if needed), resolves Bucket 2 slots (`perm[0]`, `perm[1]`, and any FK `perm[6+]`) against `worldCtx` (never touching Bucket 1!), inserts into `worldCtx.worldPermutations`, and returns `descriptor`.
   - `BlockDescriptorView.update()` uses the exact same `worldCtx.getOrCreatePermutation(descriptor)` path.
3. **Cross-Pack Java `blockstates/*.json` Visual Overlays (`variants`, Weighted Arrays, & `multipart`):**
   - Workers parse Java packs in **complete isolation** (`PackArchiveRecord` has zero base-pack IDs):
     - `assets/minecraft/textures/block/<name>.png` + `.mcmeta` $\to$ `blockTextures` + `atlasRects` + `JAVA_TO_BEDROCK_TEXTURE_MAP` tile entries.
     - `assets/minecraft/models/block/*.json` $\to$ flattened `CubeStruct`s + `BlockModel`s (`geometry.<model>`).
     - `assets/minecraft/blockstates/<block>.json` $\to$ declarative **`BlockStateVisualPatch`**:
       ```ts
       export interface JavaVariantApply {
           modelSymbol: string;
           xRotDeg: 0 | 90 | 180 | 270;
           yRotDeg: 0 | 90 | 180 | 270;
           uvLock: boolean;
           weight?: number;
       }
       export interface BlockStateVisualPatch {
           blockId: string; // "minecraft:<block>"
           variants?: Array<{
               statePredicate: Record<string, string | number | boolean>;
               apply: JavaVariantApply | JavaVariantApply[]; // single or weighted array
           }>;
           multipart?: Array<{
               when?: MultipartPredicate; // OR / AND / exact pipe-separated value lists
               apply: JavaVariantApply | JavaVariantApply[];
           }>;
       }
       ```
   - **Java-to-Bedrock State Mapping:** At Bucket 2 resolution, `WorldRegistryContext` decodes `stateBits` via `baseBlockTypeDef.states.decode(stateBits)` and normalizes property names/values through `JAVA_TO_BEDROCK_STATE_MAP` (e.g., `"minecraft:cardinal_direction"` $\leftrightarrow$ `"facing"`, boolean/integer/string normalization) before matching `statePredicate` or `when`.
   - **Overlay Resolution (`variants` vs. Weighted Arrays vs. `multipart`):**
     - The base Bedrock `BlockTypeDef` supplies `states`, `perm[3]` (`Light`), `perm[4]` (`CollisionBox`), `perm[5]` (`SelectionBox`), and **all** `perm[6+]` physics/gameplay components.
     - **Single variant:** overrides `perm[0]`, `perm[1]`, and `perm[2]` (`placement` from `(xRotDeg, yRotDeg)`).
     - **Weighted variant array (`apply[]`):** stores a compact world-local `WeightedModelVariants` entry in Bucket 2 (or deterministically selects by voxel spatial hash in `ChunkMesher`, preserving per-variant `placement` and `materialInstances`).
     - **`multipart`:** evaluates all `when` clauses against the decoded Java state map; matching `apply` clauses are flattened in Bucket 2 into a **composite multi-bone `BlockModel`** + **derived `CubeStruct` slab** (baking each clause's `(xRotDeg, yRotDeg)` into its submodel cubes and merging material slots into a unified `MaterialInstances` span), cached by `(blockId, matchingClauseBitmask)` in `worldCtx.multipartModelCache` and reclaimed via `SlabAllocator` behind the **Epoch Reclamation Barrier**.

### 7.5 Static `minecraft:transformation`, `n_way_visual_rotation`, & Per-Chunk Delta Refcounting

1. **Static `minecraft:transformation` (`scale`, `translation`, `rotation`, `rotation_pivot`) When `nWayRuleId === 0`:**
   - Bucket 1 stores `1 B` `placement` (`0..23`) in `BufferStorageUnit` plus full `TransformationDef` (`hasNonTrivialTransform`, `translation`, `scale`, `rotation`, `rotationPivot`) in `TransformationExtras` whenever any non-90° rotation, `scale !== [1,1,1]`, or `translation !== [0,0,0]` is present.
   - During Bucket 2 `minecraft:geometry` / `worldPermutations` resolution, if `TransformationDef.hasNonTrivialTransform === true` (even when `nWayRuleId === 0`), `WorldRegistryContext` allocates a **derived `CubeStruct` slab** (`totalCubes = sum(b.cubeCount for b in model.boneData)`) via `CubeGeometryRegistry.slabAllocator`, bakes `pivot`, `scale`, `rotation`, and `translation` into each cube's `offset`, `scale`, and `Int8` quaternion `rotation`, marks `GPUResourceManager.markCubeRangeDirty(slabStart, totalCubes)` (wiring `StorageUnit.onResize -> GPUResourceManager.cubes.setFromBuffer`), transforms `CollisionBox`/`SelectionBox` if applicable (`TECHNICAL_SPEC.md §5.8`), and caches the slab in `worldCtx.derivedCubeSlabs` (keyed by `(winningModelId, transformKey)`). Retired slabs are freed behind the **Epoch Reclamation Barrier**.
2. **`n_way_visual_rotation` Storage & State-Value Extraction:**
   - `GeometryComponent` (CPU-side Bucket 2 / template struct) adds `nWayRuleId: u16` (`0 = none`) referencing `NWayRule { xState?: string, yState?: string, zState?: string }`, bound at `BlockType` resolution to `(xBitShift, xMask, xValuesToDeg, yBitShift, yMask, yValuesToDeg, zBitShift, zMask, zValuesToDeg)`.
   - **Degree Lookup (Fixes Raw-Index Bug):** `stateBits` stores `BlockStates` value *indices* (`states.ts:74-95`), **not** degrees. Extraction reads `stateIdx = (stateBits >>> shift) & mask` and resolves `angleDeg = valuesToDeg[stateIdx]` (using `BlockStates.getStateValues(stateId)[stateIdx]` scaled to degrees).
3. **24-Element Octahedral Symmetry Folding vs. Arbitrary-Angle Baking:**
   - Given Euler angles `(rx, ry, rz)` resolved from `valuesToDeg` (and composed with any static `TransformationDef` if both are present):
     - Decompose each axis into `90°` step (`k_i = round(angle / 90) & 3`) + residual angle `rem_i ∈ [-45°, +45°)`.
     - If `rem_x === 0 && rem_y === 0 && rem_z === 0` and `!hasNonTrivialTransform`, fold **100%** into the 24-element octahedral rotation group $O$ (`QuadStruct.placement`, `0..23`) $\to$ **0 derived `CubeStruct`s** (up to 24× reduction).
     - Otherwise, factor the discrete 90° Y-axis rotation (`k_y`) into `QuadStruct.placement` (4× reduction) and key the derived `CubeStruct` slab by `nWayKey = "${winningModelId}:${rem_x}:${rem_y}:${rem_z}:${transformHash}"`.
     - On `ctx.nWayCubeCache` miss: compute `totalCubes = model.boneData.reduce((sum, b) => sum + b.cubeCount, 0)`, allocate `totalCubes` contiguous slots from `CubeGeometryRegistry`'s `SlabAllocator`, transform each cube's `offset`/`scale`/`Int8` quaternion `rotation`, and queue `GPUResourceManager.markCubeRangeDirty(slabStart, totalCubes)` (with `StorageUnit.onResize -> setFromBuffer`).
4. **Transactional Per-Chunk Delta Refcounting (Fixes Neighbor-Remesh & Abort Leaks):**
   - `WorldRegistryContext` stores `nWayCubeCache: Map<string, { slabStart: number; slabCount: number; refCount: number }>` and `chunkNWayRefs: Map<number /* chunkSpatialKey */, Set<string>>`.
   - `refCount` tracks the **number of meshed chunks** currently referencing `nWayKey`:
     - During `ChunkMesher.meshChunk(chunk)`: accumulate `newSet = new Set<string>()` and track `newlyCreatedKeys: string[]` allocated during this pass.
     - **On mesh commit:** diff `oldSet = ctx.chunkNWayRefs.get(chunkKey)` vs `newSet`:
       - For `k ∈ newSet \ oldSet`: `entry.refCount++`.
       - For `k ∈ oldSet \ newSet`: `if (--entry.refCount === 0) { cubeSlabAllocator.free(entry.slabStart, entry.slabCount); ctx.nWayCubeCache.delete(k); }`.
       - Store `newSet` (or delete `chunkKey` if `newSet.size === 0`).
     - **On mesh abort / exception:** immediately free every `k ∈ newlyCreatedKeys` whose `entry.refCount === 0` so aborted chunks never leak slabs.
     - On chunk unload (`ChunkManager.unloadChunk`): run the decrement over `oldSet` and delete `chunkKey` from `chunkNWayRefs`.
   - Neighbor-induced remeshes and block overwrites are **idempotent** and leak-free.

---

## 8. External IO, `PackIDB`, Budget Guards & 5-Step Compaction

### 8.1 `PackIDB` Schema & Worker Pipeline

`PackIDB` (`webcraft-packs` IndexedDB database) stores two object stores, keyed with explicit `useMers` isolation so `mers="false"` and `mers="true"` `<webcraft-context>`s never poison each other's cached records or pixel blobs:
- **`archives` (key: `cacheKey` = `"${url}#${hash}#mers=${useMers ? 1 : 0}"`):** `PackArchiveRecord` (metadata, `touchedRegistries`, `touchedSymbols`, `payloads`, `pixelHandles`, `lastUsedAt`).
- **`pixels` (key: `"${cacheKey}::${texturePath}"`):** `{ width, height, frameCount, colorRgba: ArrayBuffer, mersRgba?: ArrayBuffer }`.

**Worker Boundary Rules:**
- Workers receive `zipBuffer` as a `Transferable` (`WorkerEntryPoint`), parse `.zip` in **complete isolation** with explicit `useMers`, run `TextureMapper` (extracting per-tile padded pixel rects—including PNG-only `textures/blocks/*.png` override packs that omit `terrain_texture.json`), `GeometryMapper`, `CullingMapper`, `BlockMapper` (including Java `blockstates/*.json` + compiled MoLang ASTs), and return a single `PackArchiveRecord` + `Transferable[]` pixel buffers.
- Main thread writes `PackArchiveRecord` to `PackIDB` asynchronously, uploads pixel rects to `AtlasRegistry` via `AtlasRectAllocator` (interleaving color at `atlas_w` and MERS at `atlas_w + 1` inside `GPUResourceManager.terrainTexture` when `useMers = true`), drops JS-heap `ArrayBuffer` pixel copies immediately after `queue.writeTexture` / `DataArrayTexture` upload, and commits `PackSliceSet` into `AssetContext`.

### 8.2 Hard Budget Enforcement & Pre-Allocation Guards

| Resource | Hard Limit | Guard Location |
| :--- | :--- | :--- |
| **`texture_id`** | `65,536` (`u16`) | `BlockTextureRegistry.freeSlotAllocator` (`maxSlots = 65536`) |
| **`geometry_id`** | `65,536` (`u16`) | `CubeGeometryRegistry.slabAllocator` (`maxSlots = 65536`) |
| **Atlas Layers** | `64` (`32` color + `32` MERS when `useMers = true`) | `AtlasRectAllocator` (`maxLayers = 64`) |
| **`BlockType` (`worldTypeId`)** | `65,536` (`u16`) per world | `WorldRegistryContext.worldBlockTypes` |
| **Block States** | `16` bits per `BlockType` | `BlockStates.encode` / parse-time check |
| **Chunk `BlockPallet`** | `65,536` (`u16`) / `2^32` (fix `Chunk.allocate()` bug!) | `size <= 1 ? 0 : size <= 256 ? 1 : size <= 65536 ? 2 : 4` bytes/voxel (replacing `Math.ceil(size / 8)` which crashed at `> 32` types!) |

### 8.3 5-Step Compaction & Exhaustion Recovery Lifecycle

Triggered whenever `FreeSlotAllocator`, `SlabAllocator`, or `AtlasRectAllocator` throws `ResourceBudgetExceededError`:

1. **Phase 1 — Evict Unpinned Inactive Packs (`activeWorldRefCount === 0 && residentPinCount === 0 && epochPinCount === 0`):**
   - Sort all packs in `AssetContext` with `activeWorldRefCount === 0 && residentPinCount === 0 && epochPinCount === 0` by `lastActiveTimestamp` ascending (LRU). (Packs pinned via `residentPinCount > 0` or held by an active Epoch Reclamation Barrier are never evicted here.)
   - Evict one-by-one (freeing their `ownedSpans` and `atlasRects`, clearing `missingSymbols`, setting `resident = false`, keeping `PackIDB` record intact) and retry the allocation. If retry succeeds, **stop here** (zero remeshing of active worlds!).
2. **Phase 2 — Cross-World Liveness Scan:**
   - If active/pinned packs alone hit fragmentation or over-budget, scan **every** `World` registered in `AssetContext`.
   - Compute `liveSymbolsByPack: Map<PackId, Set<string>>`: an asset/tile in Pack $P$ is **live** if **at least one** attached `World` resolves that symbol to Pack $P$. An asset in a lower pack is skip-eligible **only if overridden in ALL attached worlds**.
   - Record every skipped symbol of a surviving pack `P` in `P.missingSymbols` (`"${registryId}:${symbol}"`) and remove the skipped symbol key from `slice.keyToId` (never leaving `P` masquerading as fully resident for compacted-out symbols).
3. **Phase 3 — Dense Replay from `PackIDB`:**
   - Flush all worlds' `pendingReclaim` Epoch Reclamation Barriers and reset `AssetContext` Bucket 1 `StorageUnit`s, `FreeSlotAllocator`s, `SlabAllocator`s, `AtlasRectAllocator`, and `derivedTexturePool`.
   - Stream live slices of active/pinned `PackArchiveRecord`s (and their live pixel tiles) densely from `PackIDB` (zero `.zip` re-fetch/re-decode).
   - Sync `GPUResourceManager` (`cubes`, `textureDescriptors`, `terrainTexture` + `terrainTextureNode.value`) and ensure `StorageUnit.onResize` bindings remain wired to `StorageBufferBinding.setFromBuffer(newBuffer)` for `cubes` and `textureDescriptors`.
4. **Phase 4 — All-World Bucket 2 Rebuild, `Chunk.pallet` Re-Link & Synchronous `remeshAllChunks()`:**
   - Because Phase 3 wiped and reassigned Bucket 1 GPU IDs, **every** `World` in `AssetContext` must execute synchronously before rendering resumes:
     - Clear and rebuild `WorldRegistryContext` (dense Bucket 2 tables, `worldBlockTypes` preserving tombstones for any unlinked chunk block identifiers, packed `worldPermutations`, derived `CubeStruct` slabs, `heldDerivedTexRefCounts`, reset `nWayCubeCache` & `chunkNWayRefs`).
     - Re-link every loaded `Chunk.pallet` from its preserved canonical `(blockIdentifier, stateBits)` entries $\to$ new `BlockDescriptor` & permutation row.
     - Invoke **synchronous** `world.chunkManager.remeshAllChunks()` across **all** worlds in `AssetContext` so zero stale `QuadStruct`s remain in VRAM.
5. **Phase 5 — Hard Budget Failure & Atomic Rollback:**
   - If allocation fails mid-load (Flow 1 step 4 or `rehydrateMissingSymbols` in Flow 2) and the strictly live working set across active worlds still exceeds `65,536` IDs or `64/32` atlas layers, **roll back** any partial `ownedSpans` (`FreeSlotAllocator`/`SlabAllocator`) and `atlasRects` (`AtlasRectAllocator`) already allocated for the failing pack/rehydration, delete the incomplete `PackSliceSet` (or restore prior `missingSymbols`), re-sync the prior valid stack, and throw `ResourceBudgetExceededError`.

---

## 9. Web Components & Engine Lifecycle APIs

### 9.1 `<webcraft-context>`, `<webcraft-pack>`, and `<webcraft-world>`

```html
<!-- Shared VRAM/Bucket-1 context for multiple worlds -->
<webcraft-context id="ctx-main" mers="false">
  <webcraft-pack packs="/packs/base.zip, /packs/faithful32.zip">
    <webcraft-world world-id="overworld"></webcraft-world>
    <webcraft-world world-id="nether"></webcraft-world>
  </webcraft-pack>
</webcraft-context>

<!-- Isolated context (independent 64-layer / 65536-ID budget) -->
<webcraft-context id="ctx-512px">
  <webcraft-pack packs="/packs/base.zip, /packs/ultra512.zip">
    <webcraft-world world-id="showcase"></webcraft-world>
  </webcraft-pack>
</webcraft-context>
```

**DOM & JS API Fixes (Replacing `webcraft-pack.ts`, `webcraft-world.ts`, `world.ts` Bugs):**
1. **Two-Channel Scoped DOM Event Routing (No `document`-Global Hijacking):**
   - `<webcraft-world>` dispatches **two** scoped `CustomEvent`s (`bubbles: true, composed: true`) on `this` (never on `document`):
     - `"request-asset-context"`: handled and `e.stopPropagation()`'d by the nearest ancestor `<webcraft-context>`, binding the world to that `AssetContext`.
     - `"request-pack-stack"`: handled and `e.stopPropagation()`'d by the nearest ancestor `<webcraft-pack>` (`PackStackController`).
   - `<webcraft-pack>` itself discovers its enclosing `<webcraft-context>` in `connectedCallback()` by dispatching `"request-asset-context"` (`bubbles: true, composed: true`) on `this` (handled and `stopPropagation()`'d by `<webcraft-context>`).
   - **Supported Topologies:**
     - Direct `<webcraft-context><webcraft-world/></webcraft-context>` (`world` binds to `AssetContext` and configures packs via JS API).
     - Stacked `<webcraft-context><webcraft-pack><webcraft-world/></webcraft-pack></webcraft-context>` (plus nested `<webcraft-pack>`s: `"request-pack-stack"` stops at nearest pack provider, while `"request-asset-context"` bubbles past `<webcraft-pack>` straight to `<webcraft-context>`!).
     - Custom-element upgrade-order safety: `<webcraft-context>` and `<webcraft-pack>` notify unattached descendant `<webcraft-world>`/`<webcraft-pack>` nodes (or re-sync on `connectedCallback` microtask) so declaration order never drops bindings.
2. **Programmatic JS API:**
   - `AssetContext`: `loadPack(url, pin?): Promise<PackHandle>`, `unloadPack(packId): void` (clears `residentPinCount = 0`; frees immediately if `activeWorldRefCount === 0 && epochPinCount === 0`, otherwise sets `pendingUnload = true`), `rehydrateMissingSymbols(stack: PackHandle[]): Promise<void>`, `compact(): Promise<void>`, `getBudgetUsage(): BudgetSnapshot`.
   - `World`: `configuredStack: PackStackSlot[]`, `setPackStack(stack: PackHandle[]): Promise<void>`, `togglePack(urlOrId: string, enabled: boolean): Promise<void>` (flips `slot.enabled` in place without losing priority slot index or `packId`), `reorderPack(urlOrId: string, newIndex: number): Promise<void>`, `getBlockDescriptor(name, states?): BlockDescriptor`.
3. **Fix `World.setPackStack` / `initRenderer()` Re-Run Bug:**
   - `World.init()` (acquiring `WebGPUDevice`, creating `WebGPURenderer`, starting `setAnimationLoop`) runs **once** per world lifecycle, never inside `setResourcePack` / `setPackStack`.
4. **Fix `ChunkManager` Material & Shared Buffer Lifecycle:**
   - `AssetContext.gpuResources` (`GPUResourceManager`) owns a shared `terrainTextureNode = TSL.texture(this.terrainTexture)` (plus `onResize` hooks wiring `CubeGeometryRegistry.storage.onResize -> this.cubes.setFromBuffer(buf)` and `BlockTextureRegistry.storage.onResize -> this.textureDescriptors.setFromBuffer(buf)`).
   - `WorldGpuResourceManager` creates **one** `MeshBasicNodeMaterial` bound to `AssetContext.gpuResources.{cubes, textureDescriptors, terrainTextureNode}` and `WorldGpuResourceManager.{quads, chunks}`. When `AtlasRegistry` grows a layer and reallocates `DataArrayTexture` (interleaved color + MERS), `GPUResourceManager` updates `this.terrainTexture = newTex` and `this.terrainTextureNode.value = newTex` (`needsUpdate = true`) **once**, so all attached worlds' chunk `Three.Mesh`es render the updated texture immediately without reassigning `mesh.material`.

---

## 10. Tradeoff & Performance Analysis (R1, R3)

### 10.1 Head-to-Head Dependency Invalidation Debate (R3)

We evaluate three invalidation strategies for `WorldRegistryContext` when a world's `configuredStack` changes, assuming a canonical workload: **1,500 `BlockTexture`s**, **1,500 `AtlasTile`s**, **500 `BlockModel`s (~2,000 `CubeStruct`s)**, **1,000 `BlockType`s**, **5,000 `BlockPermutation`s**, **61 registries**, and **1,024 loaded chunks (~30 `BlockPallet` entries/chunk, ~0.1 ms CPU remesh/chunk)**.

| Metric | (A) Pure Fine-Grained Reverse Dependency Graph | (B) Pure Coarser Registry / Component-Level (`remeshAllChunks()`) | (C) **Hybrid (Chosen):** Registry-DAG Bucket 2 + Dirty-Symbol Diff + `BlockPallet`-Filtered Remesh |
| :--- | :--- | :--- | :--- |
| **Mechanism** | Persistent reverse maps `tex -> tiles -> mats -> perms -> chunks` + `(model × mat)` cross-edges across 61 registries. | Static 61-registry DAG; rebuilds affected Bucket 2 tables and calls `remeshAllChunks()`. | Static 61-registry DAG + transient `touchedSymbols` diff from `PackSliceSet` $\to$ `changedPerms` (with `RemeshFlags`) $\to$ scan each chunk's `BlockPallet` (+ 6-neighbor expansion on `GeometryOrCulling`). |
| **Persistent RAM / World** | **6–12 MB** (JS `Map`/`Set`) or **0.8–1.8 MB** (compressed `u32` CSR arrays). | **~80–120 KB** (packed typed-array Bucket 2 tables only). | **~80–120 KB** (packed typed-array `worldPermutations` + Bucket 2 tables; 0 persistent reverse-graph RAM; shared static DAG $< 2\text{ KB}$; vs ~300–500 KB if stored as JS-object `Map`). |
| **Toggle `stone.png` (~90% chunks)** | Bucket 2: ~0.05 ms + 920 chunks = **~92.1 ms** | Bucket 2: ~0.8 ms + 1,024 chunks = **~103.2 ms** | Bucket 2 diff: ~0.2 ms + pallet scan: ~0.25 ms + 920 chunks = **~92.5 ms** |
| **Toggle `diamond_ore.png` (~3% chunks)** | Bucket 2: ~0.03 ms + 30 chunks = **~3.0 ms** | Bucket 2: ~0.8 ms + 1,024 chunks = **~103.2 ms** | Bucket 2 diff: ~0.1 ms + pallet scan: ~0.25 ms + 30 chunks = **~3.4 ms** (**30× faster than B**) |
| **Toggle Audio / Entity-Only Pack** | **~0.02 ms** (0 chunks) | ~0.02 ms (if `RemeshScope` checked) or 102 ms if naive | **~0.02 ms** (DAG skips all block/terrain registries; 0 chunks) |
| **Variable `MaterialInstances` on Model Override** | **High risk:** requires maintaining `(BlockModel × MaterialInstances)` cross-edges whenever slot names/counts change. | **Safe:** re-resolves affected `(Model, Material)` pairs cleanly. | **Safe & fast:** DAG marks `minecraft:geometry` & `minecraft:material_instances` dirty for `touchedSymbols`, diffs `worldPermutations`, expands 6-neighbors if `GeometryOrCulling`, remeshes only affected chunks (**~3–15 ms**). |
| **Complexity at 50+ Registries** | **High:** every new registry must maintain bidirectional incremental edges on load, unload, lazy perm, and compaction. | **Very Low:** declarative `RegistryDescriptor` only. | **Very Low:** declarative `RegistryDescriptor` + 1 uniform `BlockPallet` filter loop (`30,720` integer lookups $\approx 0.25\text{ ms}$). |

**Verdict:** **Strategy (C) Hybrid** achieves Strategy A's near-optimal toggle latency (`3.4 ms` on `diamond_ore.png`, `0.02 ms` on audio/entity packs) while matching Strategy B's minimal memory footprint (`~80–120 KB/world` via packed typed-array tables) and $O(1)$-per-registry extensibility at 61 registries.

### 10.2 Big-O Bounds & Numeric Memory/Latency Budgets (R1)

#### (a) Toggling a Small Override Pack (20 assets) Over a Large Base Pack (1,500 textures, 1,000 blocks, 1,024 chunks)

| Phase | Complexity | Toggle Off / On (`stone.png`) | Toggle Off / On (`diamond_ore.png`) | Toggle (`BlockModel` override) | Toggle (Audio / Entity-only) | Cold Load (Cache Miss) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| ZIP / Worker Parse + IDB Write | $O(\text{bytes}_{\text{override}})$ | **0 ms** | **0 ms** | **0 ms** | **0 ms** | ~15–40 ms (worker) |
| Atlas Upload (`DataArrayTexture`) | $O(\text{pixels}_{\text{override}})$ | **0 ms** | **0 ms** | **0 ms** | **0 ms** | ~2–5 ms (20 tiles) |
| Bucket 2 DAG + Active Dirty-Table Diff | $O(\|T_{\text{active}}\| + \|M_{\text{active}}\| + \|P_{\text{world}}\|)$ *(only active dirty Bucket 2 registries scanned)* | **~0.20 ms** | **~0.10 ms** | **~0.35 ms** | **~0.02 ms** | **0.1–0.4 ms** |
| `BlockPallet` Scan + 6-Neighbor Expansion | $O(\|C_{\text{loaded}}\| \cdot \bar{p} + 6 \cdot \|C_{\text{geom-dirty}}\|)$ | **~0.25 ms** | **~0.25 ms** | **~0.30 ms** *(incl. 6-neighbors)* | **0 ms** (skipped) | **~0.25 ms** |
| Chunk Remeshing (Budgeted + Epoch Barrier) | $O(\|C_{\text{dirty}}\|)$ (~0.1 ms/chunk; retired IDs freed at `dirtyChunks.size === 0`) | **~92.0 ms** (~920 chunks) | **~3.0 ms** (~30 chunks) | **~3–18 ms** (affected + seam neighbors) | **0 ms** (0 chunks) | **3.0–92 ms** |

#### (b) Multi-World `<webcraft-context>` Sharing vs. Isolating (2 Worlds, 1,024 Chunks Each)

| Resource | 2 Worlds Sharing 1 `<webcraft-context>` | 2 Worlds in 2 Isolated `<webcraft-context>`s | Tradeoff |
| :--- | :--- | :--- | :--- |
| **Atlas VRAM (16 px / 128 px / 256 px)** | 1× (**64 MB / 128 MB / 450 MB** at 4096²; or **16–496 MiB** (`1–31` layers, `49` 256-px tiles/layer at `272 px = 17×17` slots) at 2048², **`~992 MiB` / `62` layers** with `useMers = true`) | 2× (**128 MB / 256 MB / 900 MB** at 4096²; or up to **992 MiB** / **1,984 MiB** MERS at 2048²) | Sharing saves **50% Atlas + Cube + Texture VRAM**. |
| **`cubes` + `textureDescriptors` SSBO** | 1× (~108 KB base + ~10 KB derived) | 2× (~216 KB) | Negligible vs atlas, but shared `65,536` `u16` & `64`/`32` layer cap applies across both worlds. |
| **Bucket 2 (`WorldRegistryContext`) RAM** | 2 × **~100 KB** = **200 KB** | 2 × **~100 KB** = **200 KB** | Always isolated per world (zero cross-world interference). |
| **Per-World `quads` + `chunks` + Voxels** | 2 × **~48–64 MB** | 2 × **~48–64 MB** | Always isolated per world. |
| **When to Isolate** | Default for compatible packs (saves 50% VRAM & avoids duplicate worker decodes). | Required when two worlds mount independent 256px/512px or `useMers` packs that together exceed `64` (`32` color + `32` MERS) atlas layers or `65,536` IDs. | Explicit DOM boundary via `<webcraft-context>`. |

#### (c) Scaling from 3 Registries to 61 Registries

| Metric | 3 Hardcoded Registries (Old Draft) | 61 Data-Driven Registries (Target) | Bound |
| :--- | :--- | :--- | :--- |
| **Metadata / Catalog Overhead** | Hardcoded properties | 61 `RegistryDescriptor`s $\approx$ **7.3 KB**; DAG topo sort $< 0.01\text{ ms}$ | $O(V + E)$ |
| **Bucket 1 RAM (1,000 blocks, 5,000 perms)** | ~4–8 MB (JS `BlockComponent` objects) | ~144 KB fixed binary + ~150 KB variable + ~1 MB relational + ~80 KB `Uint16Array` perms = **~1.4 MB** | $O(\text{blocks} + \text{perms})$ |
| **Bucket 2 RAM / World** | ~50 KB | ~80–120 KB (packed typed-array `worldPermutations`; only 12 FK/visual/entity registries materialize in Bucket 2; 49 pure Bucket 1 registries share context IDs directly) | $O(\text{world perms} + \text{FK tables})$ |
| **Hot-Path Component Lookup** | `components[0]` + JS polymorphism | `perm[0..5]` direct (`0` branches); `perm[6+]` `prefixPopCount + popcount32` (`~2 ns`, $O(1)$) | $O(1)$ |

---

## 11. Step-by-Step Lifecycle Flows

### Flow 1: Cold Load & Warm IDB Load
1. `<webcraft-pack>` discovers its `<webcraft-context>` via `"request-asset-context"` and asks `AssetContext.loadPack(url)` for each pack in `packs`.
2. **Warm hit (`PackIDB.archives` has `cacheKey = "${url}#${hash}#mers=${useMers ? 1 : 0}"` matching ETag/hash):** read `PackArchiveRecord` + pixel tiles from `PackIDB` (skipping fetch & worker `.zip` parse).
3. **Cold miss:** fetch `.zip`, transfer `zipBuffer` to Web Worker (`WorkerEntryPoint`) with explicit `useMers`, compile isolated 0-based `PackArchiveRecord` (including per-tile padded pixel extraction, `GeometryMapper`, `CullingMapper`, `BlockMapper` + compiled MoLang conditions + Java `BlockStateVisualPatch`es), persist to `PackIDB` under `useMers`-scoped keys.
4. Allocate Bucket 1 spans via `FreeSlotAllocator` / `SlabAllocator` / `AtlasRectAllocator` (running Compaction Flow 5 if `ResourceBudgetExceededError` occurs, with atomic rollback of partial allocations on Phase 5 failure), shift intra-pack offsets (`cubeStartId += staticSlabBase`, `atlas_w = rect.layer`), upload per-tile color (and `atlas_w + 1` MERS when `useMers = true`) rects into `AtlasRegistry` / `GPUResourceManager.terrainTexture`, drop JS pixel buffers, and register `PackSliceSet` (`resident = true`, `missingSymbols = empty`).
5. Populate `World.configuredStack: PackStackSlot[]` (`enabled: true`), increment `activeWorldRefCount` on each pack, build `WorldRegistryContext` via topological DAG, hydrate `Chunk.pallet`s from canonical `(blockIdentifier, stateBits)` entries, and mesh visible chunks.

### Flow 2: Instant Pack Toggle Off / On
1. **Toggle Off (`world.togglePack(urlOrId, false)`):**
   - Set `slot.enabled = false` in `world.configuredStack` (preserving exact priority slot index and `packId`). Enqueue the retired `PackHandle` into `worldCtx.pendingReclaim` (`slice.epochPinCount++`); **do NOT decrement `activeWorldRefCount`, free `ownedSpans`/`atlasRects`, or release `heldDerivedTexRefCounts`/`derivedCubeSlabs` until the Epoch Reclamation Barrier clears.**
   - Propagate `slice.touchedRegistries` through the 61-registry DAG in `world.registryContext`.
   - Check `context.rehydrateMissingSymbols(world.activePackStack)`: if newly exposed symbols in underlying packs were omitted by prior Phase 2–3 compaction (`P.missingSymbols.size > 0`), stream only those symbols from `PackIDB` before rebuilding Bucket 2 (**0-op when `missingSymbols.size === 0`**).
   - Densify/rebuild Bucket 2 tables (`atlasTiles`, `minecraft:material_instances` reset + `SlabAllocator`), update packed `worldPermutations` (`old != new` $\to$ `changedPerms` with `RemeshFlags`), retain **tombstones** in `worldBlockTypes` for any deactivated placed custom blocks, re-link `Chunk.pallet`s if `blockTypes` changed, scan `Chunk.pallet`s, and enqueue dirty chunks (**expanding to 6-connected face-adjacent loaded neighbors whenever any matched `permId` carries `RemeshFlags.GeometryOrCulling`**).
   - As `ChunkManager.meshChunks(budget)` drains `dirtyChunks` to `0`, `worldCtx.flushEpochReclaim(epoch)` decrements `activeWorldRefCount` (updating `lastActiveTimestamp`), decrements `epochPinCount`, triggers any `pendingUnload`, and releases retired `derivedTexId`s / `derivedCubeSlabs`.
2. **Toggle On (`world.togglePack(urlOrId, true)`):**
   - Set `slot.enabled = true` at its preserved `configuredStack` index.
   - If `slice.resident === true`: call `rehydrateMissingSymbols(world.activePackStack)` (no-op when `missingSymbols.size === 0`), increment `activeWorldRefCount`, and run the exact same Bucket 2 DAG + `BlockPallet`-filtered remesh (+ 6-neighbor expansion on `GeometryOrCulling`, **0 fetches, 0 worker parses, 0 texture uploads** when uncompacted).
   - If `slice.resident === false` (previously LRU-evicted while `residentPinCount === 0`): replay from `PackIDB` using `slot.packId` via Flow 1 step 4, then rebuild Bucket 2.

### Flow 3: Multi-World Reorder & Out-of-Order Removal
- World A has `[Base, X, Y]`; World B has `[Base, Y, X]`. Both `X` and `Y` have `activeWorldRefCount = 2`.
- Removing `X` from World A updates World A's `configuredStack` to `[Base, Y]` and schedules `X`'s `activeWorldRefCount` decrement (`2 -> 1`) behind World A's Epoch Reclamation Barrier.
- World B's `configuredStack` remains `[Base, Y, X]` untouched (`X` and `Y` have zero `parent` pointers). Only World A runs Bucket 2 DAG diff + `BlockPallet`-filtered remesh (+ 6-neighbor expansion if geometry/culling changed). `unloadPack(X)` sets `pendingUnload = true` if `activeWorldRefCount > 0 || epochPinCount > 0`.

### Flow 4: Runtime Lazy `BlockPermutation`, Static `minecraft:transformation`, & `n_way_visual_rotation`
1. Gameplay / worldgen calls `world.getBlockDescriptor(name, states)` (or mutates via `BlockDescriptorView.update()`).
2. `WorldRegistryContext` computes `descriptor = ((stateBits & 0xFFFF0000) | worldTypeId) >>> 0`. On cache miss, evaluates compiled MoLang condition closures + any Java `BlockStateVisualPatch` (`variants`, weighted `apply[]`, or flattened `multipart` composite model/slab via Java-to-Bedrock state mapping), bakes a Bucket 2 derived `CubeStruct` slab if `TransformationDef.hasNonTrivialTransform` (`scale`/`translation`/non-90° `rotation`), resolves Bucket 2 slots (`perm[0]`, `perm[1]` via `SlabAllocator`, and `perm[6+]` FKs) into `worldCtx.bucket2Tables`, and inserts into packed `worldPermutations`.
3. When `ChunkMesher.meshChunk(chunk)` renders a block whose `GeometryComponent.nWayRuleId !== 0`:
   - Extracts `(rx, ry, rz)` from `stateBits` via `BlockStates` value lookup (`valuesToDeg[(stateBits >>> shift) & mask]`), composes with any static `TransformationDef`, folds `90°` steps into `QuadStruct.placement` (`0..23`), and if residual angles or non-trivial transform exist, resolves `nWayKey` in `ctx.nWayCubeCache` (allocating `sum(b.cubeCount)` slots via `SlabAllocator` on miss and marking GPU dirty range).
   - Stages `newlyCreatedKeys` and `newSet`, committing `chunkNWayRefs` delta refcounts only on mesh completion (immediately freeing `refCount === 0` staged slabs if meshing aborts), and freeing slabs when `refCount === 0`.

### Flow 5: Budget Exhaustion & Compaction Recovery
- On `ResourceBudgetExceededError`:
  1. Evict `activeWorldRefCount === 0 && residentPinCount === 0 && epochPinCount === 0` packs (LRU) $\to$ retry allocation.
  2. If still over budget, compute cross-world live symbols across **all** worlds in `AssetContext`, recording skipped shadowed symbols in each pack's `P.missingSymbols`.
  3. Flush all epoch reclamation barriers; reset Bucket 1 `StorageUnit`s, allocators, and `derivedTexturePool`; replay live slices densely from `PackIDB`; sync `GPUResourceManager` (and `terrainTextureNode.value` / `StorageUnit.onResize`).
  4. Rebuild `WorldRegistryContext` (retaining tombstones), re-link every `Chunk.pallet` from canonical `(blockIdentifier, stateBits)`, and run **synchronous** `remeshAllChunks()` on **every** world in `AssetContext`.
  5. If live working set still exceeds `65,536` IDs or `64`/`32` layers, roll back any partial allocations made for the failing pack/rehydration, restore prior valid state, and throw `ResourceBudgetExceededError`.

---

## 12. Reconciliation & Migration Matrix (vs. `TECHNICAL_SPEC.md` & `src/`)

| Area | Current `src/` / `TECHNICAL_SPEC.md` State | Refined `REGISTRY_SPEC.md` Resolution | Migration Action Required |
| :--- | :--- | :--- | :--- |
| **`TextureStruct` layout** | `src/engine/resource_manager/packing_schemas/rp/texture.ts` has `13b/13b` UV, `texture_u/v_exponent`, typo `a_framae_cnt`, no `ambient_occlusion`. `TECHNICAL_SPEC.md` §2.3 encodes `px >> 4` (caps at 1008 px). | `8b/8b` `atlas_u/v`, `(px >> 4) - 1` `tile_width`/`tile_height` (`16..1024 px` with parse-time `px >= 16 && px <= 1024 && (px & 15) === 0` check), `a_frame_cnt`, `ambient_occlusion: Bit(8)` (`round(ao * 25)`). | Update `texture.ts`, `textureMapper.ts`, `main.tsl.ts` (`(tile + 1) << 4`). |
| **`QuadStruct` layout** | `src/engine/resource_manager/packing_schemas/rp/quad.ts` has `uv_transformation`, `4b+4b` light, `ambient_occlusion: Bit(8)`. | `uv_rotation` (`2b`), `6b+6b` smooth corner light across Words 2–3, `ambient_occlusion` removed. | Align `quad.ts` & `mesher.ts` with `TECHNICAL_SPEC.md` §2.1. |
| **`ChunkDataStruct` stride** | `src/engine/resource_manager/packing_schemas/rp/chunk.ts` has 3×`Int32` (**12 B** in WGSL vs 16 B expected). | Explicit 4th `u32` (`biome_data`: `isGrid << 31 \| idOrOffset`), strict **16 B** stride. | Add `biome_data: Uint32` to `chunk.ts` & `gpuResourceManager.ts`. |
| **MERS Atlas Storage (`terrainTexture` vs. `mersTexture`)** | `gpuResourceManager.ts:80-81,152-215` maintains separate `terrainTexture` and `mersTexture`; `textureMapper.ts:289` outputs separate `mersBuffer` at `localLayerIndex`. | **Unified interleaved `terrainTexture`:** `atlas_w` is even (`0..62`) for color and `atlas_w + 1` (`1..63`) for MERS (`layerStride = 2`, max `32` color + `32` MERS inside `64` layers, matching `TECHNICAL_SPEC.md` §4.1). | Remove `mersTexture` / `syncMersAtlas` from `gpuResourceManager.ts`; upload per-tile color + MERS rects into interleaved layers of `terrainTexture`. |
| **In-place `volatileEntries`, Top Pack Link, & `BakedGeometry`** | `TECHNICAL_SPEC.md` §5.6 & `resourceRegistry.ts:26,65` mutate parent `StorageUnit`s in-place; `bakedGeometry.ts` & `BlockTypeRegistry.bakePermutation()` bake per-pack geometry objects. | **Superseded:** Bucket 1 is immutable; Bucket 2 (`WorldRegistryContext`) holds per-world FK tables, `MaterialInstances` `[K, tileId, flags, ...]`, & derived `CubeStruct`/AO slabs behind Epoch Reclamation Barriers. | Remove `volatileEntries`, `bindVolatile()`, `parent` pointers from `RP.ts` / `ResourceRegistry`, and delete `BakedGeometry` (`src/engine/block/bakedGeometry.ts`) & `BlockTypeRegistry.bakePermutation()`. |
| **`CullingLayerRegistry` & `moldToModel`** | `cullingRegistry.ts` does not extend `ResourceRegistry`; `moldToModel()` mutates `rule.boneId` in-place; broken `../storage/resourceRegistry` imports in 4 files. | `CullingLayerRegistry` & `CullingRegistry` are immutable Bucket 1 registries; molded `boneId[]` lives in `WorldRegistryContext` (`moldedCulling`). | Fix imports, make `CullingRegistry` immutable, wire `CullingMapper` in `workerMain.ts`. |
| **`AtlasRegistry` & `TextureMapper` PNG-only Packs** | `workerMain.ts` omits `useMers` & never calls `TextureMapper.extractAtlasBands()`; `PackStorageIO` ignores pixel buffers; `textureMapper.ts:241` exits early without `terrain_texture.json`. | Worker extracts per-tile padded pixels (and discovers `textures/blocks/*.png` directly on `terrain_texture.json`-less Bedrock override packs); `AtlasRegistry` allocates via `AtlasRectAllocator` (with empty-layer pinwheel reset) & `PackIDB` keys by `useMers`. | Replace `extractAtlasBands()` with per-tile padded pixel extraction, add PNG-only fallback in `textureMapper.ts`, wire `AtlasRectAllocator` & `PackIDB` into `workerMain.ts` / `PackStorageIO`. |
| **`Chunk.allocate()` bug** | `src/engine/chunk/chunk.ts:55` computes `Math.ceil(size / 8)` (crashes above 32 block types/chunk). | Use `size <= 1 ? 0 : size <= 256 ? 1 : size <= 65536 ? 2 : 4` bytes/voxel (`Uint8` $\le 256$, `Uint16` $\le 65536$, `Uint32` $> 65536$). | Fix `chunk.ts:55`. |
| **Runtime lazy `BlockPermutation` & `blocks.json`** | `permutations.ts:17` `conditionEvaluator` returns `false`; `BlockMapper` reads `blocks.json` but ignores it; Java `blockstates` absent. | Parse-time compiled MoLang conditions + per-world lazy `WorldResolvedPermutation` + `BlockStateVisualPatch` (`variants`, weighted arrays, `multipart`) + `blocks.json` sound/texture binding + static `TransformationDef` derived slabs. | Replace `conditionEvaluator` stub, implement `BlockStateVisualPatch`, move lazy baking to `WorldRegistryContext`. |
| **Web Components, `World.init()`, & Buffer/Texture Sync** | `webcraft-pack.ts`/`webcraft-world.ts` listen/dispatch on `document`; `world.setResourcePack` re-runs `initRenderer()`; `ChunkManager` caches stale `mesh.material`; Bucket 1 `StorageUnit.onResize` unbound. | Add `<webcraft-context>`, split scoped `"request-asset-context"` vs `"request-pack-stack"` events (`stopPropagation()`, no `document` listeners), run `initRenderer()` once, mutate shared `terrainTextureNode.value` in-place, and wire `StorageUnit.onResize -> StorageBufferBinding.setFromBuffer`. | Add `webcraft-context.ts`, refactor `webcraft-pack.ts`, `webcraft-world.ts`, `world.ts`, `gpuResourceManager.ts`, `worldLocalGpuResourceManager.ts`. |
| **`ChunkIDB` palette persistence & Tombstones** | `src/engine/world/io/chunkIDB.ts:58-108` skips state serialization and reads `blockTypeRegistry` without `& 0xFFFF`. | Persist canonical `(blockIdentifier, stateBits)` in `BlockPallet` / `toPalletRecord`, resolve via `world.getBlockDescriptor(name, states?)` (decoding `stateBits` via `BlockStates` or direct `worldCtx.getOrCreateDescriptor`), and retain tombstones on pack deactivation. | Update `chunkIDB.ts`, `pallet.ts`, & `BlockPallet.relink()`. |
