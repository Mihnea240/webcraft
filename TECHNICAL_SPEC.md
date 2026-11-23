# WebCraft Technical Specification

> Living document. Status tags: **[IMPL]** implemented, **[PLANNED]** designed but not implemented, **[PROPOSED]** suggested, awaiting confirmation, **[TODO]** undecided / missing.
> Conventions: little-endian, low-to-high bitfield packing (`packMsbFirst: false`), storage records aligned to 16 B.

---

## 1. Overview and Glossary

| Term | Meaning |
| :--- | :--- |
| **IVP** | Indexed Vertex Pulling. No vertex attributes; the vertex shader derives `quadId` from `vertexIndex >> 2` and reads storage buffers. |
| **Quad** | 4-vertex face primitive, 16 B (`QuadStruct`). |
| **TSL** | Three.js Shading Language; node graph compiled to WGSL. |
| **Packer** | `DataViewPacker` (CPU) / `TSLPacker` (GPU) bitfield serializers. Must agree on bit order. |
| **DataArrayTexture** | WebGPU `texture_2d_array<f32>`; addressed by UV plus integer layer `w`. |
| **Indirection shield** | Quads store `texture_id` (pointer into `BlockTextureRegistry`), never UVs. Atlas defragmentation/relocation updates only `TextureStruct` without remeshing. Pack overrides still require a remesh (see 5.1). |

---

## 2. Data Contracts

### 2.1 QuadStruct (16 B, `vec4<u32>`)

`quadId = quadOffsetUniform + (vertexIndex >> 2)`

**Word 0**

| Bits | Field | Notes |
| :--- | :--- | :--- |
| 0..3 | `x` | chunk-local X, 0..15 |
| 4..7 | `y` | chunk-local Y |
| 8..11 | `z` | chunk-local Z |
| 12..17 | `tint_method` | colormap index, 0..63 |
| 18..19 | `uv_rotation` | **Decision:** resolved fully on CPU. 0=0°, 1=90°, 2=180°, 3=270°. All values valid. **[TODO: code]** `quad.ts` still declares `uv_transformation`. |
| 20 | `face_dimming` | directional dimming enable |
| 21 | `alpha_mask_tint` | tint applies only to alpha-masked pixels |
| 22..24 | `normal` | **local** `Face` of the cube (indexes `uvs[]`), 0..5 = +X, +Y, +Z, -Z, -Y, -X (see 2.6, 2.8) |
| 25..29 | `placement` | orientation code, 0..23 (see 2.8) |
| 30..31 | padding | 0 |

> Replaces the previous `uv_transformation` mode field (None / Random / UV-Lock). UV-lock and random rotation are both collapsed by the mesher into `uv_rotation`. Shader: `cornerIndex = (quadVertexIndex + uv_rotation) & 3`.

**Word 1**

| Bits | Field | Notes |
| :--- | :--- | :--- |
| 0..15 | `geometry_id` | FK into `CubeGeometryRegistry` |
| 16..31 | `texture_id` | FK into `BlockTextureRegistry` |

**Word 2 & Word 3: smooth corner light (`6 b + 6 b`), `corner_ao`, and `random_offset_id`** (64 bits total, zero wasted bits)

`ambient_occlusion` is moved out of `QuadStruct` into `TextureStruct` (2.3), freeing 8 bits so each of the 4 corners stores **6-bit `block_light` + 6-bit `sky_light`** (0.25-step smooth light average across the corner's 4 touching voxels: sum in `0..60`, fitting in `0..63`) alongside `corner_ao` and `random_offset_id`:

- **Word 2 (32 b):**
  - `0..5`: `corner[0].block_light` (6 b, `0..60` = sum of 4 voxels)
  - `6..11`: `corner[0].sky_light` (6 b, `0..60`)
  - `12..17`: `corner[1].block_light` (6 b)
  - `18..23`: `corner[1].sky_light` (6 b)
  - `24..31`: `corner_ao[0..3]` (4 × 2 b: `0` = unoccluded, `3` = max)
- **Word 3 (32 b):**
  - `0..5`: `corner[2].block_light` (6 b)
  - `6..11`: `corner[2].sky_light` (6 b)
  - `12..17`: `corner[3].block_light` (6 b)
  - `18..23`: `corner[3].sky_light` (6 b)
  - `24..31`: `random_offset_id` (8 b; jitter preset id, `0` = none; indexes `jitterPresets`, see 2.7)

> **Why `6 b + 6 b`:** Each corner already averages up to 4 neighbor light values (`0..15`); storing the integer sum `0..60` (decoded via `* 0.25` in the shader) preserves exact `0.25`-step smooth lighting per vertex and avoids fragment-shader bilinear blending. During GPU compute relighting (3.7), bits `24..31` of both Word 2 (`corner_ao`) and Word 3 (`random_offset_id`) are preserved with `& 0xFF000000`.

### 2.2 CubeStruct (48 B, `array<vec4<u32>, 3>`)

Indexed by `geometry_id`. Offsets and scales are in 1/16 voxel units (x 1/16 on GPU).

| Byte | Size | Field | Notes |
| :--- | :--- | :--- | :--- |
| 0..3 | 4 | `rotation` | 4 x Int8 quaternion; `0` = identity (reserved) |
| 4..9 | 6 | `offset` | 3 x Float16 |
| 10..15 | 6 | `scale` | 3 x Float16 |
| 16..19 | 4 | `uvs[0]` East | `u,v` 0..255; `w,h` signed -128..127 |
| 20..23 | 4 | `uvs[1]` Up | |
| 24..27 | 4 | `uvs[2]` South | |
| 28..31 | 4 | `uvs[3]` North | |
| 32..35 | 4 | `uvs[4]` Down | |
| 36..39 | 4 | `uvs[5]` West | |
| 40 | 1 | `texture_width` | model UV space width (px), 1..255 |
| 41 | 1 | `texture_height` | model UV space height (px) |
| 42 | 1 | `inset` | shrink along normal to avoid z-fighting |
| 43 | 1 | padding | |
| 44..47 | 4 | padding | WGSL alignment |

> `uvs[]` is indexed directly by `QuadStruct.normal` (`Face` enum order, see 2.6): `uvs[normal]`. No remap table.

**Face UV units and scaling**

- **[IMPL] simple form:** integer `u, v` (0..255) and signed `w, h` (-128..127), in **pixels (texels) of the model's `texture_width x texture_height` space** (Bedrock convention). This is why `texture_width` / `texture_height` are required. Earlier "1/16th units" wording was wrong.
- **[PLANNED] scaled form:** values are fixed-point with a default scaling factor, so UVs can express **fractions of a texel** and **negative values** (negatives have a use: mirroring / flipped spans, and possibly origins before 0). Not implemented; the simple form was kept on purpose.
- Constraints to resolve when implementing: `u, v` are currently unsigned, so negative origins need a signed or biased encoding; a scale factor trades range for precision (8 bits at 0.5 texel gives about +/-63 texels).
- **[PROPOSED]** `uv_step`: texels per stored UV unit (default 1 = current behaviour; e.g. 0.25 gives quarter-texel precision). Not to be confused with `CubeStruct.scale`, which is the cube's geometric size. It can be a global constant, or stored per cube in the existing padding (byte 43 or bytes 44..47) if different cubes need different range/precision. Per-cube costs no extra bits per quad or face.
- Decoded UV in texels: `texel = stored * uv_step`; then scaled to the atlas by `tile_size / texture_width` (see 2.2).

Quaternion packing: `q = round(clamp(c,-1,1) * 127) & 0xFF`; `packed = (qx<<24)|(qy<<16)|(qz<<8)|qw`. `(0,0,0,1)` packs to `0` and takes the no-rotation fast path.

**UV scaling [PROPOSED]:** model UVs are authored in absolute pixels of `texture_width x texture_height`. The shader scales them by `tile_size / texture_width` (float multiply). Pack resolution therefore never affects model data. A shift (`1 << (a-b)`) is only a fast path when both sizes are powers of two.

**Permutation-baked entries [PLANNED]:** the scale and translation parts of a permutation's `minecraft:transformation` are baked into new `CubeStruct` entries (`offset`, `scale`) for that permutation; see 2.8. Identical results are deduplicated through `CubeGeometryRegistry.keyToId`.

### 2.3 TextureStruct (8 B, `uvec2`)

Current layout **[IMPL]**:

| Word | Bits | Field |
| :--- | :--- | :--- |
| 0 | 0..12 | `atlas_u` (13 b, slot X; px = X*16 + 8) |
| 0 | 13..25 | `atlas_v` (13 b, slot Y) |
| 0 | 26..31 | `atlas_w` (6 b, layer 0..63) |
| 1 | 0..3 | `texture_u_exponent` (log2 width) |
| 1 | 4..7 | `texture_v_exponent` (log2 height) |
| 1 | 8..15 | `a_frame_cnt` (0/1 = static) |
| 1 | 16..23 | `a_speed` (ticks per frame) |
| 1 | 24 | `blend_frames` |
| 1 | 25..31 | padding |

> **[TODO: code]** Confirmed typo: the code spells the field `a_framae_cnt` (`packing_schemas/texture.ts`, `parsers/textureMapper.ts`). Rename to `a_frame_cnt`.

Proposed layout **[PROPOSED]**: tile dimensions in 16 px multiples (matching the 16 px slot grid, so non-power-of-two tiles like 48 px work in 6 bits) and 8-bit `ambient_occlusion` moved in from `QuadStruct` so the mesher does not copy it per quad.

| Word | Bits | Field |
| :--- | :--- | :--- |
| 0 | 0..7 | `atlas_u` (8 b; 256 slots covers up to a 4096 px layer) |
| 0 | 8..15 | `atlas_v` (8 b) |
| 0 | 16..21 | `atlas_w` (6 b, layer 0..63) |
| 0 | 22..27 | `tile_width` (6 b, in 16 px units, 1..63 -> 16..1008 px; `px = tile_width << 4`) |
| 0 | 28..31 | reserved (4 b) |
| 1 | 0..5 | `tile_height` (6 b, in 16 px units, 1..63 -> 16..1008 px; `px = tile_height << 4`) |
| 1 | 6 | `blend_frames` (1 b) |
| 1 | 7 | reserved (1 b) |
| 1 | 8..15 | `a_frame_cnt` (8 b, byte-aligned) |
| 1 | 16..23 | `a_speed` (8 b, ticks per frame, byte-aligned) |
| 1 | 24..31 | `ambient_occlusion` (8 b, byte-aligned; float mapped to 0..255, cloned per material instance when overridden) |

Non-square tiles are allowed by the format (`AtlasBuilder` occupancy grid already tracks 2D `neededWidth x neededHeight` slots). Base unique textures/flipbooks live 1:1 in Bucket 1 (`BlockTextureRegistry`). When a block's `material_instances` overrides `ambient_occlusion` (`!= 1.0`, Bedrock `0..10` range), the world's Bucket 2 context (`WorldRegistryContext`, see `REGISTRY_SPEC.md`) allocates a derived `TextureStruct` slot from `BlockTextureRegistry`'s free-list, copies the winning base `TextureStruct`, and stamps the custom 8-bit `ambient_occlusion` — preserving Bucket 1 immutability across worlds.

### 2.4 ChunkDataStruct and quad-to-chunk addressing

```ts
ChunkDataStruct = { x: Int32, y: Int32, z: Int32 } // 4th word: see note below
```

**[TODO: verify] Stride:** in WGSL a struct of three `i32` has size 12 and alignment 4, so an array of it has a 12 B stride, not 16 B. To keep the 16 B record (and have the free 4th word for the biome grid offset), declare an explicit fourth member (e.g. `tint_offset: u32`) or use a `vec4`. Check the WGSL that Three.js actually emits.

Quads carry no chunk id. Binding is per draw call:

- One `Three.Mesh` per non-empty chunk. `mesh.position = chunkCoord * 16`.
- `userData.quadOffset` and `userData.chunkOffset` are read by uniforms with `.onObjectUpdate(...)`.
- `quadId = quadOffsetUniform + (vertexIndex >> 2)`; `finalVertex = transformed + vec3(x, y, z)`.
- `setDrawRange(0, quadCount * 6)`.

**Why one draw per chunk [IMPL]:** WebGPU multi-draw-indirect is not available through Three.js, and `quadBuffer` contains unallocated holes between chunk slabs, so each chunk is currently its own draw call. This gives a per-chunk transform matrix from Three.js for free, so the chunk record in `chunksStorageNode` is **not** used for placement.

**Alternative: Instanced Quad Pages (single draw call) [PROPOSED, to benchmark]:**

- `BlockAllocator` already allocates `quadBuffer` in fixed-size blocks (`QUAD_BUFFER_BLOCK_SIZE`, e.g. 64 or 128 quads for opaque/cutout — 64 quads = 256 verts keeps tail waste near ~5% while hitting full 32/64-wide GPU vertex warps).
- Draw the entire pass in **one instanced draw call**: `indexCount = BLOCK_SIZE * 6`, `instanceCount = numActiveBlocks`.
- Attach a per-instance vertex attribute `ivec2(blockOffset, chunkId)` (8 B per active block) via `InstancedBufferAttribute`. The hardware input assembler supplies both values directly in registers — zero extra storage buffer indirection and zero bits added to `QuadStruct`.
- In the vertex shader: `quadId = blockOffset + (vertexIndex >> 2)`. World position is offset by `chunksStorageNode[chunkId].xyz * 16`.
- **Partially-filled tail blocks:** unused trailing quad slots in a chunk's last block are zeroed (`0`), collapsing their 4 vertices to `(0, 0, 0)`. The GPU triangle setup discards zero-area degenerate triangles before rasterization.
- **Tradeoff to benchmark (vs. 1 draw per chunk):** eliminates 1,000+ Three.js `Mesh` draw calls/uniform updates per frame and shrinks the shared `indexBuffer` from 6 MB (`MAX_QUADS_PER_CHUNK`) down to a few KB (`BLOCK_SIZE`), at the cost of vertex shader invocations on ~`BLOCK_SIZE / 2` degenerate tail quads per chunk.
- **Translucent pass page-size & sorting ideas (needs closer analysis, does not affect `QuadStruct`):** translucent chunks are often sparse (e.g. 4–24 quads) and order-dependent (cannot be split across multiple size-bucket draws). Two candidate designs to evaluate alongside OIT:
  - *Smaller uniform translucent pages (`BLOCK_SIZE = 16` or `32`)*: 16 quads = 64 verts matches 1 full 64-wide wavefront / 2 × 32-wide warps with ~7.5 wasted tail quads/chunk, while keeping back-to-front instance sorting in one instanced draw call (`translucentInstanceBuffer` ordered far-to-near).
  - *Per-chunk GPU workgroup bitonic sort (Idea)*: for nearby non-coplanar translucent chunks (skipping flat coplanar water layers), a 1-pass compute shader loads up to 512 quads + `(distSq, tid)` keys into `var<workgroup>` (`12 KB <= 16 KB`), sorts descending (`-1.0` for tail slots), and writes sorted `QuadStruct`s back across `pageOffsets[tid >> PAGE_SHIFT] + (tid & PAGE_MASK)` in-place in VRAM — keeping translucent quads VRAM-only and preserving GPU-relit lighting in Words 2 & 3 (fallback/scratch needed above 512 quads). Alternative: classic per-chunk sorted index draws for translucent chunks only.

**Chunk record purpose:** per-chunk data that quads must not carry, currently planned for **biome tinting**.

**Biome tint design [PROPOSED — Decided]:**

- **`tint_method` (6 b, per quad)** selects the tint channel (`none`, `grass`, `default_foliage`, `birch_foliage`, `evergreen_foliage`, `dry_foliage`, `water`, or fixed tint indices). Untinted blocks (`tint_method == 0`, ~80–90% of quads) skip all biome lookups.
- **Pack-load `biomeColorTable[biomeId][tint_method]`:**
  - Colormap PNGs (`textures/colormap/grass.png`, `foliage.png`, `birch.png`, `evergreen.png`, `dry_foliage.png`, `swamp_grass.png`, `swamp_foliage.png`) are **evaluated once on pack/world load and discarded** — never kept resident for runtime sampling.
  - Each `(biomeId, tint_method)` entry resolves to a constant RGB color using:
    1. Default `minecraft:climate` (`AdjTemp = clamp(temperature, 0, 1)`, `AdjDownfall = clamp(downfall, 0, 1) * AdjTemp`) sampled against the channel's colormap, OR
    2. `resource_pack/biomes/*.client_biome.json` overrides (`minecraft:grass_appearance`, `minecraft:foliage_appearance`, `minecraft:dry_foliage_color`, `minecraft:water_appearance`) — literal hex colors (e.g. `mesa`), named colormaps (`swamp_grass`, `swamp_foliage`), and `grass_is_shaded` (Dark Forest multiplier). *(Note: `minecraft:map_tints` in BP biome JSON controls the in-game filled map item only, not 3D world rendering.)*
  - **Why RGB is resolved before blending (never blending `(temperature, downfall)`):** Override biomes (`mesa`, `swamp`, `water`) bypass `grass.png`/`foliage.png` entirely, and interpolating 2D colormap coordinates between contrasting climates (e.g. cold ↔ dry) cuts across unrelated green interior pixels on `grass.png`.
- **Per-chunk storage (`ChunkDataStruct` 4th word):**
  - **Bit 31 (`isGrid`):**
    - `0` (~85% single-biome chunks, uniform across the chunk + its 1-cell blend border): bits `0..30` hold the constant **`biomeId`** directly (**0 extra grid bytes**). Vertex shader does 1 L1-cached read into `biomeColorTable[biomeId][tint_method]`.
    - `1` (~15% biome-border chunks): bits `0..30` hold **`biomeGridOffset`** into a shared biome-grid storage buffer containing **one `6×6×6` grid of `u8 biomeId`s (216 B)** per border chunk (`4×4×4` block quart cells + a 1-cell neighbor border halo so adjacent chunks compute identical weights along shared edges).
  - **Uploaded once on chunk load:** Because biomes do not change when blocks are placed or broken, block edits/remeshes **never** rewrite the biome grid, one shared `216 B` `biomeId` grid serves all `tint_method` channels (grass, leaves, ponds) without per-channel RGB grid duplication, and Resource Pack swaps only update `biomeColorTable` (zero chunk re-meshing).
- **Vertex shader trilinear interpolation (`isGrid == 1 && tint_method != 0`):**
  - Map chunk-local vertex position `(vx, vy, vz)` (`0..16`) to grid space `g = v * 0.25 + 0.5` (`0.5 .. 4.5` across `0..5`), `i = floor(g)`, `f = fract(g)`.
  - Read the 8 surrounding cell `biomeId`s (or 4 in 2D XZ when Y-invariant), resolve `biomeColorTable[biomeId][tint_method]` for each, and trilinearly `mix()` them.
  - Because `isGrid` is uniform per chunk (zero warp divergence), the `216 B` grid + small `biomeColorTable` stay 100% L1-cache resident, and each quad's 4 vertices evaluate independently, this produces smooth **4-corner per-quad biome blending** while keeping `QuadStruct` at **16 B (`vec4<u32>`)**.

**Jitter hash source [PROPOSED]:** hash integer world block coordinates `chunk.xyz * 16 + local xyz` (from the chunk record), not coordinates recovered from the float model matrix, so the hash stays exact and deterministic.

### 2.5 Limits

| Resource | Bottleneck | Limit | Budget |
| :--- | :--- | :--- | :--- |
| Atlas layers | `atlas_w` 6 b | 64 | 64 x 2048² x 4 B ≈ 1.07 GB |
| Textures | `texture_id` 16 b | 65,536 | 512 KB |
| Cube geometries | `geometry_id` 16 b | 65,536 | 3.125 MB |
| Quads (initial) | `INITIAL_QUAD_BUFFER_SIZE` | 2,000,000 (expandable) | 32 MB |
| Chunks (initial) | `INITIAL_CHUNK_BUFFER_SIZE` | 4,096 (expandable) | 64 KB |
| Chunk volume | 4 b per axis | 16³ | 4096 voxels |
| Quads per chunk | shared index buffer size | TBD (`MAX_QUADS_PER_CHUNK`) | 24 B per quad of capacity |

> Cube geometries now also absorb per-permutation transform baking (2.8). The 65,536 cap is shared by all packs.

### 2.6 Face and facing conventions **[IMPL]**

The `Face` enum (`Faces` class) is the single source of truth and is used throughout the engine, including `QuadStruct.normal`.

| Value | Face (directional) | Face (cardinal) | Normal |
| :--- | :--- | :--- | :--- |
| 0 | RIGHT | EAST | +X |
| 1 | TOP | UP | +Y |
| 2 | FRONT | SOUTH | +Z |
| 3 | BACK | NORTH | -Z |
| 4 | BOTTOM | DOWN | -Y |
| 5 | LEFT | WEST | -X |

- Directional and cardinal names are aliases for the same values.
- `opposite(face) = 5 - face` (0<->5, 1<->4, 2<->3). This relies on the order above.
- `Facing` (horizontal look direction): EAST=0, NORTH=1, WEST=2, SOUTH=3.
- `Faces.rotated(face, facing)` leaves TOP/BOTTOM unchanged and otherwise offsets the index in `Horizontal = [EAST, SOUTH, WEST, NORTH]` by `facing`.
- **Quirk [TODO: verify]:** `Facing` runs E, N, W, S (counter-clockwise from above) while `Horizontal` runs E, S, W, N (clockwise). Adding one to the other makes `rotated(EAST, Facing.NORTH)` return SOUTH. Confirm this is intended.

### 2.7 Jitter presets **[PROPOSED]**

Foliage jitter samples a random point inside an ellipsoid (modelled on the Bedrock definition; **[TODO: verify exact parameters against the Bedrock wiki]**).

- `QuadStruct.random_offset_id` (8 b) indexes the binary `RandomOffsetComponentRegistry` (`jitterPresets` storage buffer, 5.8). **Id 0 = no jitter** (default component entry; shader skips the hash).
- Entry (16 B, padded): ellipsoid radii `(rx, ry, rz)` and optional center offset `(cx, cy, cz)`, 3 x Float16 each (plus step counts if quantised).
- Identical definitions are deduplicated in `RandomOffsetComponentRegistry`. Ceiling: 256 presets across all packs.
- **Sampling:** `point = ballLUT[hash(blockX, blockY, blockZ) & 255]`; `offset = point * (rx, ry, rz) + center`. `ballLUT` is ~256 points uniformly distributed inside the unit ball (3 x Int8 packed per u32), so no trig or rejection sampling is needed. Table size can grow if repetition becomes visible.
- **Rules:** hash the **block** world coordinates (never the quad), so every cube/quad of a multi-cube block moves together; apply the offset in world axes **after** `placement`.

### 2.8 Placement and `minecraft:transformation` **[PLANNED]**

Bedrock's `minecraft:transformation` (settable per permutation) has three parts. Each has a fixed home:

| Part | Where it goes |
| :--- | :--- |
| `rotation` (90° multiples per axis) | `placement` (5 b, 0..23), stored in `TransformationComponent` (`perm[2]`, 5.8) and copied into every quad |
| `scale` | baked into derived `CubeStruct` entries (`scale`, `offset`), updated in-place in the pack's slice or overflowed to the top pack chain link if a child pack increases cube count (5.6) |
| `translation` | baked into derived `CubeStruct` entries (`offset`), updated in-place in the pack's slice or overflowed to the top pack chain link if a child pack increases cube count (5.6) |

- `placement` is derived from the block state / `transformation` when the permutation is parsed. Orientation variants without scale/translation share the exact same `GeometryComponent` (`perm[0]`) and `MaterialInstancesComponent` (`perm[1]`) and differ only in `TransformationComponent` (`perm[2]`). Variants with scale/translation pre-allocate derived cube entries in their pack slice (or overflow to a top pack chain link only when a child pack overrides the target model with more cubes).
- `placement` selects one of 24 axis-aligned orientations (the rotation group O), applied as **swizzle + sign flips** (no quaternion math). The full group O_h (48, with mirrors) needs one more bit. **[TODO]** Mirrored models.

**Shared contract (CPU and GPU):**

- The 0..23 numbering of `placement`.
- **GPU:** a swizzle/sign LUT. The vertex shader rotates the whole model (positions) and derives the **world** face direction from the local `normal` (needed for `face_dimming` and future directional effects).
- **CPU:** `placementFaceMap[24][6]` (local face -> world face, 144 B). The mesher **is orientation-aware** and uses it for:
  1. **Culling:** Bedrock culling rules can be directional; rule directions are in the block's local frame and are mapped to world directions through `placement` before testing the neighbour.
  2. **Corner light and AO:** sampled from the neighbour in the face's **world** direction (a furnace facing east samples east, not north).
  3. **UV-lock:** resolved from the world face and `placement` into `uv_rotation` (see 6).
- `normal` stays the **local** cube face, so `uvs[normal]` indexing needs no remap.

**Culling of transformed geometry (author's decision):** the engine does not infer whether a face still touches the cell boundary after scale/translation. A slab translated up by 0.5 must not have its top face culled by the block above; this is expressed by the pack author through a culling rule. The engine stores nothing beyond `placement`; no per-permutation flush mask.

---

## 3. Rendering Pipeline

### 3.1 Passes

- **Cutout (opaque pass):** `MeshBasicNodeMaterial({ transparent: false, side: FrontSide })`; foliage, leaves, doors use alpha discard. **[IMPL]**
- **Translucent (water, ice, stained glass):** secondary pass, depth write off, sorted or OIT. Requires its own slab allocator (`BlockAllocator`) and quad buffer/range separate from the opaque pass, with its own draw submission (classic per-chunk sorted index draws, WBOIT, or small `16`/`32`-quad instanced pages + per-chunk GPU bitonic sort — see 2.4, needs closer analysis). **[PLANNED]**

### 3.2 Draw submission and culling

- One mesh per non-empty chunk, shared `indexBuffer` (`[0,1,2, 0,2,3]` repeated, offset by 4 per quad) and shared material.
- **Index buffer [IMPL]:** 32-bit indices. A `Uint16` buffer would cap a chunk at 16,384 quads (4 per block on average), which custom block models could exceed. Capacity cost is 24 B per quad (6 indices x 4 B), e.g. 65,536 quads = 1.5 MB, 262,144 quads = 6 MB. Only the first `6 * quadCount` entries are read per draw, so capacity only needs to cover the largest chunk.
- **[PROPOSED]** Fixed `MAX_QUADS_PER_CHUNK` constant (value TBD). **[TODO]** Overflow behavior in the mesher (drop quads with a warning, split the chunk into two draws, or error).
- **Why indexed:** the 4 vertices of a quad are shaded once and shared by both triangles. A non-indexed draw (`quadId = vertexIndex / 6`) would drop the index buffer and the cap but run the vertex shader 6 times per quad.
- `frustumCulled = false`; coarse culling by only queuing visible loaded chunks (CPU).
- Occlusion/face culling is CPU-driven in `ChunkMesher` via 1D bitwise slicing.

### 3.3 Greedy meshing: deliberately absent

1. Stretched quads need extra size bits, pushing `QuadStruct` past 16 B.
2. Corner AO / smooth light does not interpolate correctly over merged spans.
3. Bitwise slicing (`slice & ~(slice << 1)`) is ~0.1 ms/chunk and yields unit quads that match IVP.

### 3.4 Animated textures **[PLANNED, not implemented]**

- Flipbook frames are split and stacked vertically in the atlas; each frame is padded independently.
- `frameIndex = floor(tick / a_speed) mod a_frame_cnt`
- `frameSpan = tile_height + 16` (exact height + 8 px padding per side, derived from the descriptor; no extra field)
- `effective_v = atlas_v_px + frameIndex * frameSpan`
- `blend_frames = 1`: linear blend between `frameIndex` and `(frameIndex + 1) mod a_frame_cnt`.

### 3.5 LOD and view distance

1:1 voxel-to-quad, no decimation. Distance is managed by cylindrical chunk load radius; unloaded chunks release their quad blocks to `ChunkRenderRegistry`. LOD meshing is **[TODO]**.

### 3.6 Per-vertex AO, smooth light, and shader diagonal flip **[PROPOSED — Decided]**

A quad is drawn as two triangles split along the corner 0-2 diagonal. The rasterizer interpolates linearly *per triangle* (barycentric), not bilinearly across the quad. If the four corner values are not coplanar (`ao0 + ao2 != ao1 + ao3` or uneven corner light), the shading depends on which diagonal is used, which produces anisotropic streaks.

- ~~**CPU:** if `ao0 + ao2 > ao1 + ao3`, set `ao_flip = 1`. **Shader:** AO and light read `corner = (vertexIndexInQuad + ao_flip) & 3`; positions and UVs keep their own indexing.~~
- **Bug in the above:** the index buffer fixes the diagonal at vertex 0-2. Shifting only the AO/light lookup rotates the pattern by 90° on the face and leaves the diagonal where it was. A real flip must shift position, AO, light and UV together: `c = (v + flip) & 3`, UV corner `(c + uv_rotation) & 3`. The cyclic shift keeps the winding order.
- **Chosen approach — Shader-computed diagonal flip (0 bits):** Every vertex invocation already loads Words 2 and 3 (all four corners' `corner_ao` and `6 b + 6 b` light). The vertex shader computes `flip` directly from the combined per-corner brightness (`aoFactor * light`) — `flip = (b0 + b2 > b1 + b3) ? 1 : 0` (or `b0 + b2 < b1 + b3` to match the brighter diagonal) — and applies the cyclic shift `(v + flip) & 3` across position, UV, AO, and corner light. Fragment bilinear mixing is explicitly rejected to keep the fragment shader minimal and avoid passing 6 extra varying floats.
- Vertex color: `vColor = biomeTint * faceDimming * mix(1, aoCurve[corner_ao], ao_strength) * lightmap(block_light * 0.25, sky_light * 0.25)`.

### 3.7 Light updates **[PLANNED: GPU relight]**

Corner light is baked into Words 2 & 3 (`6 b + 6 b` per corner), so any light change requires touching the affected quads (a torch can affect up to 8 chunks). Minecraft (Java and Bedrock) bakes per-vertex light at mesh time and rebuilds affected sections off-thread; day/night and flicker go through a lightmap lookup, so they need no rebuild.

**Chosen direction: GPU relight via compute shader.**

- On a light change, upload the affected chunk's voxel light + opacity (16³ + 1-voxel border = 18³, ~6 KB) and dispatch a TSL compute pass over the chunk's `[quadOffset, quadOffset + quadCount)` range that recomputes the 4-voxel smooth corner sums (`0..60`) and rewrites bits `0..23` of Word 2 (corners 0–1) and Word 3 (corners 2–3) in-place in VRAM, preserving `corner_ao` (`Word 2 bits 24..31`) and `random_offset_id` (`Word 3 bits 24..31`) via `& 0xFF000000`.
- **Why:** zero per-frame shader cost (Words 2 & 3 stay baked), no remesh / face culling, and once Three.js's `StorageBufferAttribute` CPU mirror is bypassed for `quadBuffer` (custom `GPUBuffer` + `queue.writeBuffer`), meshed quads do not need to stay in RAM at all (saves ≥32 MB).
- **Single-source-of-truth option:** run the same compute pass on initial mesh upload (CPU mesher leaves lighting bits `0..23` in Words 2 & 3 zeroed), so the smooth-light + corner-opacity rule exists only in the compute shader, not duplicated on CPU and GPU.
- **Moving lights** (held torch, entities): a small uniform array of dynamic point lights, evaluated per vertex as `max(baked, falloff(dist))`, without occlusion (as shader packs do). No dispatch needed.
- **Lightmap [PROPOSED]:** `(block, sky)` -> color through a 16 x 16 LUT updated per frame (day/night, flicker, gamma) instead of a plain multiply.
- **CPU mirror of quads [IMPL, to remove]:** `ChunkManager.quadBuffer` is currently a `Three.StorageBufferAttribute` over a 32 MB `Uint32Array`, which holds all quads in RAM. Replacing it with direct `queue.writeBuffer` staging lets worker buffers be freed immediately after upload.

---

## 4. Atlas and Textures

### 4.1 Layout and padding

- Layer: 2048 x 2048 RGBA8 (current).
- **MERS addressing [IMPL]:** a tile's MERS data lives at `(atlas_u, atlas_v, atlas_w + 1)`: same slot, next layer. No extra descriptor field. The MERS atlas can currently be written by the atlas builder.
  - Consequences: layers are allocated as (color, MERS) pairs, so the 64-layer cap means at most 32 color layers; `targetBaseLayer` in relocation must be even; a MERS tile must have the same size and padding as its color tile.
  - Tradeoff (accepted for now): tiles without MERS data still reserve their MERS slot, so VRAM is roughly doubled even when most blocks have no MERS texture. **[TODO]** Revisit if high-res packs need the VRAM (alternatives: separate MERS descriptor / sparse MERS atlas).
- Each tile is surrounded by an 8 px border copied from edge pixels (`AtlasBuilder.paddImage()`, including corners).
- Slot grid is 16 px; a tile occupies `ceil((size + 16) / 16)` slots per axis (e.g. 48 px -> 64 px -> 4 slots).
- A tile must never cross a layer boundary; if it does not fit, advance to the next layer.
- **Non-square & multi-slot placement:** `AtlasBuilder`'s 2D occupancy grid already tracks `neededWidth x neededHeight` slots; `fits()` only requires adding the bounds check `x + width <= this.occupancy.x && y + height <= this.occupancy.y` **[TODO: code]**.

### 4.2 Mipmaps and Bedrock `padding` / `num_mip_levels`

- Bedrock's `terrain_texture.json` specifies `"num_mip_levels": 4` (mips 0..3) and `"padding": 8` ($2^{\text{num\_mip\_levels} - 1} = 8\text{ px}$).
- Because a texel at mip 3 covers $8 \times 8$ base pixels, an 8 px border protects all 4 mip levels **regardless of whether the tile is 16 px or 256 px**, provided the `DataArrayTexture` only generates/samples `num_mip_levels` (4 levels, `maxLod = 3`) rather than mipmapping the 2048² layer all the way down to 1x1 (11 levels).
- **Why `unitSize = 16` is optimal with `padding = 8`:** every power-of-two tile size $2^k$ ($16, 32, 64, 128, 256$) plus $2 \times 8 = 16\text{ px}$ of padding equals $2^k + 16$, which is an **exact multiple of 16 px** ($32, 48, 80, 144, 272\text{ px} = 2, 3, 5, 9, 17$ slots) with zero internal slot waste. Increasing `unitSize` to 32 would force $48, 80, 144, 272$ to round up and waste space.

### 4.3 Layer budget and high-res packs

- Hard limit: `atlas_w > 63` throws OOM. `AtlasRegistry` grows in 16.77 MB (one layer) increments.
- All textures are resident on the GPU at once.

Estimates (own estimate, ~1,500 terrain textures, no mips, 8 px padding per side, 4096² layers). Mips add ~33%.

| Tile size | Cell size | Tiles per layer | Layers | VRAM |
| :--- | :--- | :--- | :--- | :--- |
| 16 | 32 | 16,384 | 1 | 64 MB |
| 128 | 144 | 784 | 2 | 128 MB |
| 256 | 272 | 225 | 7 | ~450 MB |
| 512 | 528 | 49 | ~31 | ~2 GB |

Mitigation options (none decided):

1. Cap tile resolution at load time by dropping top mips, based on a device budget.
2. GPU compression (BC7 / ASTC / ETC2 via KTX2/Basis).
3. Larger layers (4096²) to reduce layer count.
4. Lazy residency / LRU layer eviction (existing TODO).

### 4.4 Tile coordinate invariant

`localUv_px = modelUv * ((tileSize << 4) / modelTextureSize)`, `UV_px = tileSlot * 16 + (8, 8) + localUv_px`, `UV_norm = UV_px / ATLAS_DIMENSIONS`.

### 4.5 Animation Atlas Footprint, GPU Compression & Streaming Considerations **[DEFERRED — Future Optimization]**

> **Current Decision:** Keep the existing atlas packing order and in-atlas flipbook layout for now to stay focused on the `ResourceRegistry` refactor. The measurements and tradeoffs below are recorded for future high-res (128–512 px) and compression work.

#### 1. Measured Vanilla Flipbook Footprint
Measured against `.cache/bedrock-samples/resource_pack/textures/flipbook_textures.json` (**83** flipbook entries, **1,124+** frames; **2,555** total block texture files in `textures/blocks/`):
- Because each frame is padded independently with an 8 px border, a 16×16 frame occupies **32×32 px (4 slots, 75% padding)** and a 32×32 flowing liquid frame occupies **48×48 px (9 slots)**.
- The 72 PNG flipbooks alone consume **6,016 / 16,384 slots (36.7%)** of a 2048² layer (~40–45% including the remaining 11 entries).
- **High-res impact (512 px, 528×528 padded, 49 tiles per 4096² layer):**
  - ~1,500 static tiles ≈ **31 layers** (~2.0 GB RGBA8 / ~2.7 GB with mips; **~500 MB / ~670 MB with 4:1 BC7/ASTC 4×4**).
  - Adding ~1,124 flipbook frames (~2,624 total tiles) pushes a 512 px pack to **~54 layers** (~4.6 GB RGBA8 / ~1.16 GB BC7 with mips) and **108 layers** with `useMers = true` (exceeding the 6-bit 64-layer `atlas_w` cap).
  - *Note:* GPU compression shrinks **VRAM and sampling bandwidth by 4×** (8 bpp vs 32 bpp), but does **not** reduce pixel slot count or layer count.

#### 2. Orientation & Cross-Layer Constraints
- Packing flipbook frames **horizontally** (`effective_u = atlas_u_px + frameIndex * frameSpan`) reduces row height dramatically for row-first packers (e.g., 32×16 px frames = `64 × 2` slots instead of `2 × 64` slots).
- High-res long strips (e.g., 32 × 128 px frames = `288` slots) exceed a single 128-slot (2048 px) layer axis in either direction and would require 2D block wrapping (`col = frame % cols`, `row = frame / cols`) or 1-slot streaming to avoid multi-layer shader math.
- Entries in `flipbook_textures.json` that phase-shift/reuse identical strips (e.g. `bubble_column_outer_a..d`, `fire_0`) can be deduplicated by underlying strip texture.

#### 3. In-Atlas Strips vs. 1-Slot Streaming (Minecraft Approach) vs. BC7 Compression
| Strategy | Atlas Space | `blend_frames` | BC7 / ASTC / ETC2 Compatible? | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **All frames in terrain atlas** *(current plan)* | ~40–45% of a 2048² layer (16 px) | Native in fragment shader | **Yes (100%)** — 8 px padding is `4×4`-block aligned; BC7 cuts VRAM 4× (~1.6 MB for vanilla flipbooks) | Simplest; zero per-tick updates; high-res strips can hit layer width/count caps. |
| **1 atlas slot + GPU compute/render blit** *(from unpadded GPU flipbook buffer)* | ~2% of a layer (83 slots) | Native in compute/blit pass (`mix(A, B, t)`) | **No** — WebGPU forbids `STORAGE_BINDING` and `RENDER_ATTACHMENT` on compressed formats (and all layers in one `texture_2d_array` must share one format). Also `rgba8unorm-srgb` forbids `STORAGE_BINDING` (use `rgba8unorm` + sRGB view or `RENDER_ATTACHMENT`). | Eliminates 4× per-frame padding + shader flipbook math + cross-layer strips; incompatible with single-array BC7. |
| **1 atlas slot + `copyTextureToTexture`** *(Minecraft Java/Bedrock approach)* | ~2% of a layer (83 slots) | Discrete frames only (no live blend on compressed formats) | **Yes** (copying pre-compressed `4×4`-aligned blocks + mips 0..3 from a BC7 staging texture) | Zero shader animation math, frees 17 bits in `TextureStruct`, keeps 512 px packs at ~31 layers; requires updating all 4 mip levels on tick (20 Hz). |

*(Pre-stitched per-pack images in `PackIDB`—1 tight `W × H` slot-aligned image per pack uploaded via 1 `queue.writeTexture` and rebased by `(atlas_u += x, atlas_v += y, atlas_w += layer)`—should also be evaluated alongside per-tile blobs when implementing `PackIDB`.)*

---

## 5. Packs and Registries

### 5.1 Scope of `texture_id` stability

- **Atlas relocation only:** `texture_id` shields active chunk meshes from **atlas-internal moves** (e.g. row shifts, layer defragmentation, or `atlasDelta` relocation), which rewrite only `TextureStruct` at the existing `texture_id` (`addUpdateRange()`).
- **Pack stack changes require a remesh:** attaching, detaching, or reordering a resource pack changes `keyToId` resolutions (patched into volatile foreign-key slots via `bindToRp()`, see 5.6) and triggers `remeshAllChunks()`. No logical-id override table on the GPU.

### 5.2 Cascading packs

- `pack.linkedClone(newUrl)` creates a child registry chain; `keyToId` checks the local map, then delegates to `parent`.
- Loaded pack slices stay resident at fixed offsets in memory; toggling or reordering packs re-links `parent` pointers and runs `bindToRp(activeHead)` (5.6). Deactivated packs are only evicted and compacted (`applyDeltas`) when resident memory exceeds a budget.
- Atlas growth is logical; physically, growing a texture array requires allocating a new `DataArrayTexture` and copying existing layers. **[TODO: code]**

### 5.3 Single-buffer `AtlasTileRegistry` & flattening `textures: [...]` arrays **[PLANNED]**

In `terrain_texture.json`, Mojang's `textures: ["path0", "path1", ...]` array syntax is used by hardcoded C++ `BlockLegacy::getVariant()` classes (e.g. `pointed_dripstone` / `sulfur_spike` indexing `0` = down, `1` = up), whereas data-driven `minecraft:material_instances` only accepts a string shortname.

- **Parse-time flattening:** When `TextureMapper` parses a `textures: [...]` array, it registers each element in `AtlasTileRegistry` under its filename basename (e.g. `"sulfur_spike_down_base"`, `"sulfur_spike_up_base"`) and aliases the parent key (`"sulfur_spike_base"`) to index `0`.
- **Single `VariableBufferStorageUnit<Uint16Array>` (no `variationStorage` or negative pointers):**
  - Because every tile entry is now guaranteed to be either a single texture or a weighted random `variations` list, `variationStorage`, `variationWritePointer`, `AtlasTileDelta`, and negative Int16 sign-extension (`-varOffset`) are eliminated.
  - Each entry `tile = storage.get(tileId)` (`Uint16Array`) encodes its mode by length:
    - **`tile.length === 1` (`[textureId]`):** Single texture fast path (`return tile[0]`, zero hash math).
    - **`tile.length > 1` (`[texId0, weight0, texId1, weight1, ...]`):** Weighted random variations (`2N` elements); `hash3D(worldX, worldY, worldZ)` selects a variant on demand.

### 5.4 `keyToId` scope

Atlas (layer/pack keys), AtlasTile (`terrain_texture.json` keys + flattened array basenames), BlockTexture (normalized paths), CubeGeometry (model names + hashed params, including baked permutation transforms), BlockModel, ChunkRender (chunk coordinate hash).

### 5.5 Local 0-based pack slices and stitch-time relocation formulas

Each pack is parsed by the worker into an isolated, **0-based local slice** (`StandardRegistryDelta`, `AtlasDelta`) and cached in IndexedDB keyed by `packUrl` alongside its **Volatile Relocation Table** (`(localOffset, symbol)[]`).

When stitching a pack delta onto a target registry chain at `targetBase* = targetRegistry.writePointer()`, the 0-based slice is bulk-copied at `targetBase*`, its `keyToIdMap` entries are registered as `localId + targetBase*`, intra-pack offsets are shifted (`TextureStruct.atlas_w += targetBaseLayer`, `BlockModel.boneData[].cubeStartId += targetBaseCube`), and cross-pack volatile foreign keys are patched in-place by `bindToRp(activeHead)` (5.6).

### 5.6 Resident Pack Slices & Volatile Foreign-Key Refresh **[PLANNED]**

Rather than following Minecraft's VFS approach (which merges files first and re-stitches the entire texture atlas, mipmaps, and models from scratch on every pack change—causing a multi-second loading screen and preventing per-pack binary caching), WebCraft keeps pre-stitched pack slices resident in memory and treats **cross-pack foreign keys in `StorageUnit`s as volatile**:

1. **Leave loaded binary assets resident in memory (Per-Pack Binary Caching):**
   - Each pack's atlas layer(s), mipmaps, `TextureStruct`s, `CubeStruct`s, `BlockModel`s, and `ComponentRegistries` are built once into a pack-scoped slice (and cached in IndexedDB by `packUrl`).
   - Toggling or reordering packs only re-links the `parent` pointers in the `ResourcePack` chain and runs `bindToRp(activeHead)` + `remeshAllChunks()`, with **zero PNG decoding, zero 2D bin-packing, zero mipmap generation, and zero GPU texture uploads**.
   - *Tradeoff vs. Minecraft VFS:* Overridden base-pack textures stay resident in VRAM unless total atlas layers cross a memory threshold, at which point deactivated packs are evicted and remaining slices are compacted (`applyDeltas`).
2. **Non-Volatile vs. Volatile `StorageUnit` Fields & IndexedDB Relocation Table (No Cascading CoW):**
   - **Non-Volatile Registries** (`AtlasRegistry`, `BlockTextureRegistry`, `CubeGeometryRegistry`, `BlockModelRegistry`, `CullingRegistry`, pure-value `ComponentRegistries`, and **`BlockPermutationRegistry`**) only contain intra-pack data or intra-pack component indices. Because a `BlockPermutation` in Pack A points to Pack A's own `ComponentRegistries`, `BlockPermutation` (`Uint16Array`) never needs to be cloned or mutated when another pack overrides a texture or model.
   - **Volatile Foreign-Key Registries** (`AtlasTileRegistry`, `GeometryComponentRegistry`, `MaterialInstancesComponentRegistry`) hold cross-asset foreign keys (`texture_id`, `modelId`, `cullingId`, `tile_id`). When the worker compiles a pack, it records every volatile slot as a flat **Relocation Table** `(localOffset, symbol)[]` in that pack's IndexedDB cache entry (never kept in RAM after linking).
   - On `bindToRp(activeHead)`, the engine fetches each active pack's Relocation Table from IndexedDB, resolves `activeHead.<targetRegistry>.keyToId(symbol)`, writes `buffer[packBase + localOffset] = resolvedId` **directly in-place inside the `StorageUnit`**, and drops the relocation table so zero strings remain in RAM:
     - `AtlasTileRegistry.storage`: overwrites `texture_id` slots in-place (handling `.png`-only override packs without touching `MaterialInstances` or `BlockPermutation`).
     - `GeometryComponentRegistry.storage`: overwrites `modelId` and `cullingId` slots in-place.
     - `MaterialInstancesComponentRegistry.storage`: overwrites `tile_id` slots in-place.
3. **In-Slice Derived Clones vs. Top Pack Link Overflow (Variable Cube-Count Edge Case):**
   - **Fixed-size derived entries (`TextureStruct` with custom `ambient_occlusion`, and `CubeStruct` when cube count does not grow):** At parse time, the defining pack allocates a dedicated slot in its own slice. On `bindToRp(activeHead)`, the relocation step copies the winning base `TextureStruct` / `CubeStruct`s **in-place into that dedicated slot** and stamps the custom `ambient_occlusion` or `scale/translation`—no extra allocation needed.
   - **Variable-length overflow edge case (Child pack model has more cubes):** The only case that cannot be patched in-place inside the defining pack's slice is when Pack A applies `scale/translation` to `"geometry.chair"` (e.g. 4 cubes) and Pack B overrides `"geometry.chair"` with a model containing **more cubes** (e.g. 10 cubes). This edge case is handled by allocating the expanded `CubeStruct`s in a lightweight **Top Pack Chain Link** at the head of the stack.
4. **Chunk palette sync:** before meshing after a pack change, `BlockPallet` refreshes its cached `permutations[]` references from the active pack head's `BlockPermutationRegistry`.

### 5.7 Bedrock ECS core & Java Edition resource pack bridge **[PLANNED]**

**Why Bedrock ECS is the engine's canonical description layer:**

- **Java Edition resource packs are strictly client-visual** (`pack.mcmeta`): they can only override textures (`.png` + `.png.mcmeta` animation), cube elements (`models/block/*.json`), and state-to-model tables (`blockstates/*.json`). Java resource packs **cannot** declare new block types, block states, traits (e.g. `cardinal_direction` placement behavior), collision/selection boxes, light emission, or custom culling rules — in Java Edition those are hardcoded in Java bytecode/mods.
- **Bedrock's component system (BP + RP)** is a data-driven ECS that describes the full block (states, placement traits, physics, light emission, culling rules, geometry, material instances, and custom engine extensions such as `webcraft:lod`).
- Therefore, WebCraft uses the **Bedrock ECS as its native description layer**, populated at boot by a pre-compiled base pack (`addon.zip`, generated offline from vanilla definitions via `scripts/preprocess-rp.mjs`).

**Bridging Java resource packs at runtime:**

Because a Java resource pack only ever touches visual data (a strict subset of the ECS corresponding to textures, `minecraft:geometry`, `minecraft:material_instances`, and `minecraft:transformation`), Java packs do not need to define full blocks:

| Java Pack Asset | Target in WebCraft (Layered on Base Pack) |
| :--- | :--- |
| `assets/minecraft/textures/block/<name>.png` | Normalized via `JAVA_TO_BEDROCK_TEXTURE_MAP` (e.g. `grass_block_top` -> `grass_top`), stitched into `AtlasRegistry` + `BlockTextureRegistry`, and bound in-place in `AtlasTileRegistry` via `bindToRp` (5.6). |
| `<name>.png.mcmeta` (`animation`) | Maps 1:1 to `TextureStruct` (`frametime` -> `a_speed`, `interpolate` -> `blend_frames`, `frames` -> vertical strip slicing). |
| `assets/minecraft/models/block/<model>.json` | Flattens `parent` chain and `elements[]` into `CubeStruct`s + `BlockModel` (`geometry.<baseShape>`). Per-element `shade` -> `face_dimming`, per-face `rotation` -> `uv_rotation`, `tintindex` -> `tint_method`, `cullface` -> face culling rule. |
| `assets/minecraft/blockstates/<block>.json` | Matches existing `BlockStates` on the base pack's `BlockType`, defining a child `BlockPermutation` whose static visual slots (`perm[0..2]`: `Geometry`, `MaterialInstances`, `Transformation`) point to the Java pack's components while keeping the base pack's `Light`, `CollisionBox`, and `SelectionBox` component IDs (`perm[3..5]`). |

**Offline Base-Pack Preprocessor (`scripts/preprocess-rp.mjs`) & Vanilla Block-Component Dataset:**

Because Mojang's official `bedrock-samples` repository does not ship data-driven `BP/blocks/*.json` files for vanilla blocks (vanilla blocks remain hardcoded in C++ inside the official Bedrock client), WebCraft generates a complete **Vanilla Bedrock-Component Dataset** (which can also be published as a standalone community repository defining all vanilla blocks in the Bedrock component schema):

1. **Visuals & Permutations (`InventivetalentDev/minecraft-assets`):**
   - `java-model-resolver.mjs` flattens Java `models/block/*.json` inheritance chains into deduplicated Bedrock geometries (`vanilla_geometries.geo.json`).
   - `java-blockstate-resolver.mjs` compiles Java `blockstates/*.json` (`variants` and `multipart`) into Bedrock `description.states`, `minecraft:traits`, `permutations[]` (with MoLang `query.block_state(...)` conditions), `minecraft:geometry`, `minecraft:material_instances`, and `minecraft:transformation` (handling complex multi-state blocks like `pointed_dripstone` / spikes without custom code).
2. **Physical, Lighting & Collision Components (`PrismarineJS/minecraft-data`):**
   - Rather than relying solely on regex heuristics in `scripts/archetypes/*.mjs`, the pipeline ingests `blocks.json` (`emitLight` -> `minecraft:light_emission`, `filterLight` -> `minecraft:light_dampening`, `hardness` -> `minecraft:destructible_by_mining`, `resistance` -> `minecraft:destructible_by_explosion`) and `blockCollisionShapes.json` (per-state AABB arrays -> `minecraft:collision_box` and `minecraft:selection_box`).
3. **Manual Overrides & Custom Engine Archetypes:**
   - Any Bedrock-specific overrides or custom components provided in the source pack (`behavior_pack/blocks/*.json`) merge on top of the generated definitions before outputting `addon.zip`.

### 5.8 Binary Component ECS & `ComponentRegistry` Architecture **[PLANNED]**

Rather than storing JS class instances or strings on `BlockPermutation` (or pre-joining visual components into a monolithic `BakedGeometry` object), every component type—both the 39 built-in Bedrock components and arbitrary addon Custom Components—is backed by its own **per-component `ResourceRegistry`** (`rp.componentRegistries[componentTypeId]`), and each `BlockPermutation` is a flat `Uint16Array` of component registry indices.

#### 1. Non-Volatile vs. Volatile `StorageUnit` Fields
- **Non-Volatile Data (`BlockPermutation`, Pure-Value Components):**
  - Parsed once into binary at pack load and cached in IndexedDB.
  - Because `BlockPermutation` (`Uint16Array`) only stores intra-pack component indices (`perm[0]` = that pack's `GeometryComponent`, `perm[1]` = that pack's `MaterialInstancesComponent`, etc.), `BlockPermutation`s and pure-value `ComponentRegistries` (`light_emission`, `collision_box`, `selection_box`, `friction`, `flammable`, etc.) are **100% non-volatile** and never change when other packs override models or textures.
- **Volatile Foreign-Key Fields (`GeometryComponent`, `MaterialInstancesComponent`, `AtlasTile`):**
  - During worker parsing, every volatile foreign-key slot (`modelId`, `cullingId`, `tile_id`, `texture_id`) is recorded in that pack's IndexedDB **Relocation Table** as `(localOffset, symbol)` (plus optional `scale/translation` or `customAo` modifiers).
  - Whenever `bindToRp(activeHead)` runs, it loads the Relocation Table from IndexedDB, resolves each `symbol` against `activeHead`, **mutates the foreign-key integer fields directly in-place inside the `StorageUnit`**, and drops the table so zero strings remain in RAM.

#### 2. Replacing `BakedGeometry` with First-Class Binary Visual Components
Separating `geometry`, `material_instances`, and `transformation` into their own binary `ComponentRegistries` eliminates the special `Slot 0` (`BakedGeometry`) hack and deduplicates visual data across permutations (e.g., 24 rotation permutations of a block share a single `GeometryComponent` ID and `MaterialInstancesComponent` ID, differing only in their 1-byte `TransformationComponent` ID):

- **`GeometryComponent` (`BufferStorageUnit`, 8 B):**
  - `modelId: u16` (index into `BlockModelRegistry`, already pointing to scaled/translated cubes if transformed)
  - `cullingId: u16`
  - `cullingLayer: u8`
  - `uvLockMask: u8` (6-bit per-face mask)
  - `boneVisibilityMask: u16` (evaluated per permutation)
- **`MaterialInstancesComponent` (`VariableBufferStorageUnit` of `u16`):**
  - Dense `Uint16Array` of resolved `texture_id`s (or `AtlasTileRegistry` IDs) indexed by the model's `u8` interned material slot ID (`0 = "*"`, `1..N = named slots`).
- **`TransformationComponent` (`BufferStorageUnit`, 1 B):**
  - `placement: u8` (`0..23` discrete rotation index written to `QuadStruct.placement`). Scale and translation are baked into the model's `CubeStruct`s and `CollisionBox`/`SelectionBox` at link time.

#### 3. Static Header (`Slots 0..5`) + Sparse Bitmask Tail (`Slots 6+`) on `BlockPermutation`
Every `ComponentRegistry` reserves **index `0` for the implicit Bedrock default** of that component.

To eliminate `popcount32` and branch checks in hot engine loops (Mesher, Lighting, Physics, Raycaster), the first 6 slots of every `BlockPermutation` (`Uint16Array`) are **fixed static slots** (12 bytes total), defaulting to `0` when omitted in JSON:

| Static Slot | Component Type | Index `0` Default in `ComponentRegistry` | Hot Consumer |
| :--- | :--- | :--- | :--- |
| **`perm[0]`** | `GeometryComponent` | Full `16³` cube model | Mesher |
| **`perm[1]`** | `MaterialInstancesComponent` | Default / missing tile | Mesher |
| **`perm[2]`** | `TransformationComponent` | Identity (`placement = 0`) | Mesher |
| **`perm[3]`** | `LightComponent` | `emission = 0, dampening = 15` (packed `u8`) | Mesher / Light Engine |
| **`perm[4]`** | `CollisionBoxComponent` | Full `16³` AABB | Physics |
| **`perm[5]`** | `SelectionBoxComponent` | Full `16³` AABB | Raycaster / Outline |

**Unifying Static and Dynamic Lookups (`masks[0] |= 0b0011_1111`):**
- `BlockType.masks` (`Uint32Array`) and `BlockType.masksPrefixPopCount` (`Uint8Array`) always initialize with bits `0..5` set (`masks[0] = 0b0011_1111`).
- **Hot paths** read `perm[0]`..`perm[5]` directly via constant indices with **zero `popcount32` and zero null checks**.
- **Cold / optional Bedrock components (`id = 6..38`) and unbounded addon Custom Components (`id >= 39`)** are appended densely starting at `perm[6]` and looked up in $O(1)$ (~2 ns, zero loops) via:
  ```ts
  const maskId = id >> 5;
  const maskBit = 1 << (id & 31);
  if (maskId >= masks.length || (masks[maskId] & maskBit) === 0) return 0; // 0 = implicit default
  const slot = prefixPopCount[maskId] + popcount32(masks[maskId] & (maskBit - 1));
  return perm[slot];
  ```

#### 4. Storage Archetypes Across All 39 Bedrock Components + Custom Components

| Storage Archetype | Registry Storage Unit | Components |
| :--- | :--- | :--- |
| **1. Pure Marker Flag** *(bit in mask, no data)* | None (`bit` presence = boolean) | `replaceable`, `flower_pottable` |
| **2. Fixed Binary Struct** | `BufferStorageUnit<Struct>` | **Core Static (`0, 2, 3, 5`):** `geometry` (8 B), `transformation` (1 B), `light_emission` + `light_dampening` (1 B), `selection_box` (`6×f16`)<br>**Optional Scalar/Struct:** `map_color` (`u32`), `friction` (`f32`), `flammable` (`2×u8`), `movable` (`u8`), `support` (`u8`), `chest_obstruction` (`u8`), `precipitation_interactions` (`u8`), `entity_fall_on` (`f32`), `redstone_conductivity` (`u8`), `redstone_consumer` (`u8`), `redstone_producer` (`2×u8`), `tick` (`2×u16 + u8`), `leashable` (`3×f16`), `random_offset` (`6×f16 + 3×u8`) |
| **3. Variable-Length Binary** | `VariableBufferStorageUnit` | **Core Static (`1, 4`):** `material_instances` (`u16[]` tile IDs), `collision_box` (`1..N` AABBs of `6×f16`)<br>**Optional:** `tags` (`u16[]` interned tag IDs) |
| **4. Relational / Rule / Custom** | `ArrayStorageUnit<T>` *(or custom schema)* | `embedded_visual`, `item_visual`, `destruction_particles`, `connection_rule`, `placement_filter`, `liquid_detection`, `destructible_by_mining`, `destructible_by_explosion`, `sound`, `instrument_sound`, `display_name`, `crafting_table`, `loot`, `block_entity`, `custom_components`, and arbitrary addon `"namespace:comp"` definitions |

---

## 6. Gameplay-Side Systems

### 6.1 Entity & Block-Entity Rendering (`CubeStruct` Vertex Pulling + CPU Bone Matrices) **[PLANNED]**

Entities (mobs, players, dropped items) and animated Block Entities (chests, signs, beds, banners) do **not** use the terrain `QuadStruct` buffer (which assumes integer `0..15` voxel coordinates, 24 discrete orientations, and CPU neighbor-face culling) and do **not** allocate `THREE.SkinnedMesh` geometries. Instead, they use **Direct `CubeStruct` Vertex Pulling**:

1. **Shared `CubeStruct` Buffer (`uCubeBuffer`):**
   - Bedrock entity models (`models/entity/*.geo.json`) use the exact same cube format as block geometries and pack into the same 48 B `CubeStruct` (storing `bone_id` in byte 43).
2. **Implicit 6 Faces per Cube (No `QuadStruct` Stream):**
   - Because entities never cull individual faces against neighbor blocks, the entity pass draws directly from `uCubeBuffer` using the shared `[0,1,2, 0,2,3]` index buffer (`24` vertices / `36` indices per cube):
     - `localCubeIdx = vertexIndex / 24`
     - `face = (vertexIndex / 4) % 6`
     - `corner = vertexIndex % 4`
3. **CPU Animation Evaluation & Bone Matrix Buffer (`uBoneMatrices`):**
   - Bedrock animations (`RP/animations/*.animation.json`) define per-bone `position`, `rotation`, and `scale` via either continuous **MoLang formulas** (`math.cos(query.anim_time * ...)`) or **keyframe timelines** (`linear` / `catmullrom`), orchestrated by state-machine **Animation Controllers** (`RP/animation_controllers/*.json`).
   - Because Minecraft entities have very few bones (2 for chests, 6–12 for mobs) and rely on MoLang queries + hierarchical parent-child pivots, a CPU system evaluates active animations once per frame, multiplies the bone hierarchy into flat `mat4x3<f32>` (48 B) matrices in a `Float32Array`, and uploads them to `uBoneMatrices` (~75 KB/frame for 200 entities).
   - The entity vertex shader pulls `CubeStruct[instance.cubeStart + localCubeIdx]`, multiplies by `uBoneMatrices[instance.boneBase + cube.boneId]`, and samples the entity texture in a single instanced draw call.

### 6.2 Terrain Meshing, Workers & Lighting

- **Complex blocks:** stairs, slabs, fences, torches decompose into cubes in `pushModelQuads()` (reading `GeometryComponent`, `MaterialInstancesComponent`, and `TransformationComponent` from `perm[0..2]`) and use the terrain `QuadStruct` pipeline.
- **Meshing schedule:** `ChunkManager.meshChunks(budget)` with a per-frame budget. Mesher is synchronous on typed arrays and designed for Transferable offload.
- **Workers:** asset parsing and atlas stitching run in Web Workers (`workerEntryPoint.ts`).
- **Mesher and orientation:** the shader does not know what "UV-lock" is; the mesher resolves it from the world face (via `placementFaceMap`) and `placement` into `uv_rotation`. The same map drives directional culling and light/AO sampling (2.8).
- **Lighting:** `6 b` block + `6 b` sky per corner (`0..60`, `0.25`-step smooth light across Words 2 & 3); BFS flood fill; boundary queries via `completeWithNeighbours()`; updated in-place on GPU via compute relight pass preserving `corner_ao` & `random_offset_id` (3.7).

#### 6.2.1 Why Not a Full GPU Compute Mesher (Evaluated & Deferred)
Moving the bitwise chunk mesher to a `@workgroup_size(16, 16, 1)` WGSL compute shader (paired with a GPU page free-list and a single `drawIndexedIndirect` Instanced Quad Pages call) was evaluated and deferred in favor of CPU Web Worker meshing:
1. **`var<workgroup>` 16 KB Cap vs. Multi-Layer Culling:** Unpacked $16^3$ `u16` `palletId`s take 8 KB of shared memory, leaving room for only one 3 KB `axisBuffers` (`3 * 256` `u32`s) at a time. While palettes and components can stay in VRAM (cached by hardware L1/L2), chunks with $N$ active `cullingLayer`s must re-scan all 4,096 voxels + 6 neighbor borders $N$ times across `workgroupBarrier()`s (vs. 1 pass on CPU).
2. **Multi-Pass Page Allocation Requires Two-Pass Meshing:** Different material pipelines (Opaque/Cutout, Double-Sided, Translucent) require separate page buckets and `instanceBuffer` swap-and-pop state. Because a SIMT warp cannot block mid-emission waiting for 1 thread to pop a new 128-quad page from the global `freeList`, the compute shader must run a 2-pass **Count $\to$ Allocate Pages $\to$ Emit** loop.
3. **Custom Model Warp Divergence:** Resolving `BlockModel` bones (`boneVisibilityMask`) $\to$ `CubeStruct`s $\to$ directional `CullingRule`s (`placementFaceMap`) $\to$ weighted `AtlasTile` variations causes severe SIMT divergence when 1 thread hits a complex block (stairs/fences) while 31 threads in the warp idle.
4. **Dual-Residency Overhead:** Gameplay (`getLight`, physics, raycasting) still requires chunks and palettes on the CPU. CPU Worker bitwise meshing already runs in ~0.1 ms/chunk off the main thread while keeping all heavy vertex math (IVP, transforms, UVs, jitter, tinting) and relighting (3.7) on the GPU.

---

## 7. Known Quirks and Traps

### 7.1 Three.js / TSL

- **Stub buffers need >= 2 elements** (`stride * 2`), otherwise TSL infers a single uniform struct instead of `array<T>`.
- **Vector arrays in structs** must use WGSL-native strings, e.g. `'array<vec4<u32>, 3>'`.
- **Shared-material uniforms:** use `.onObjectUpdate(frame => frame.object.userData...)`, otherwise all meshes show the last mesh's offsets.

### 7.2 WebGPU

- Sampling a `DataArrayTexture` needs explicit `.depth(layer)`.
- `queue.writeTexture` across layers only works when all layers share the same (x, y) box. A write spanning a layer boundary must be split.
- `packMsbFirst: false` must match on CPU and GPU.

### 7.3 Bedrock formats

- `terrain_texture.json` entries may be a string, object, or array of objects with optional weights; normalized into `Texture2` and flattened by basename for arrays (5.3).
- Flipbooks are tall strips (W x W*N); slice into N frames and pad each frame separately.
- Missing weights: `defaultWeight = floor((100 - sum(defined)) / unweightedCount)`.

---

## 8. Cross-System Invariants

1. Storage array stride = element size rounded up to its WGSL alignment. 16 B is required only for uniform buffers and for types containing `vec3`/`vec4`/16-aligned members. Current strides: `QuadStruct` 16 B (`vec4<u32>`), `CubeStruct` 48 B (struct, align 16), `TextureStruct` 8 B (`vec2<u32>`), `ChunkDataStruct` 16 B (needs an explicit 4th member, see 2.4).
2. CPU and GPU packers agree on bit order (`packMsbFirst: false`).
3. Shared 32-bit index buffer `[0,1,2, 0,2,3]` (offset 4 per quad) for all chunk and entity meshes; capacity must cover `MAX_QUADS_PER_CHUNK` (or `QUAD_BUFFER_BLOCK_SIZE` if using Instanced Quad Pages, 2.4).
4. Draw range is always `(0, Q * 6)`.
5. Tile coordinates in the shader must match the atlas builder's padding (8 px) and slot size (16 px).
6. `placement` numbering (`0..23`) is identical in the shader swizzle/sign LUT and the CPU `placementFaceMap` (2.8).
7. Every `ComponentRegistry` reserves index `0` for its implicit Bedrock default, and `BlockType.masks[0]` always sets bits `0..5` (`0b0011_1111`) so static slots `perm[0..5]` and sparse tail slots `perm[6+]` share a single layout invariant (5.8).

---

## 9. Decisions Log

| Decision | Reason |
| :--- | :--- |
| `uv_rotation` (2 b) replaces `uv_transformation` | UV-lock and random rotation are easier on the CPU; shader stays branchless. |
| Animation frame stride derived from tile height | No extra field; frames padded independently. |
| `tile_width` / `tile_height` in 16 px units (6 b each) on `TextureStruct` | Matches the 16 px slot grid; supports non-power-of-two multiples of 16 px (e.g. 48 px) up to 1008 px while saving 8 bits in `TextureStruct` (2.3). |
| `ambient_occlusion` (8 b) moved from `QuadStruct` to `TextureStruct` | Material-level float property (`0..10`) mapped to 8 bits (byte-aligned in `TextureStruct` Word 1); frees 8 bits in `QuadStruct` Word 3 to fit `6 b + 6 b` smooth corner light (`48 b`) + `corner_ao` (`8 b`) + `random_offset_id` (`8 b`). Custom `ambient_occlusion != 1.0` allocates a world-scoped derived `TextureStruct` slot via `WorldRegistryContext` (2.1, 2.3). |
| `6 b + 6 b` smooth corner light in `QuadStruct` Words 2 & 3 | Stores exact `0.25`-step neighbor-averaged block & sky light (`0..60`) per corner in vertex data, eliminating fragment-shader bilinear mixing; shader diagonal flip `(v + flip) & 3` resolves anisotropy with 0 bits (2.1, 3.6). |
| Chunk `isGrid` flag + `6×6×6` `u8 biomeId` grid + pre-resolved `biomeColorTable` | Evaluates colormaps + `*.client_biome.json` once on load (discarding PNGs); ~85% single-biome chunks pay 0 grid bytes (`isGrid = 0`), ~15% border chunks upload one `216 B` `biomeId` grid once on load and trilinearly interpolate in the vertex shader — giving 4-corner smooth biome blending while keeping `QuadStruct` at `16 B` (2.4). |
| Greedy meshing omitted | Preserves 16 B `QuadStruct` and smooth per-corner AO/lighting; 1D bitwise slicing is ~0.1 ms/chunk (3.3). |
| `Face` enum is canonical face order (`CubeStruct.uvs[normal]` direct indexing) | Same `Face` order on CPU and GPU; no remap lookup table (2.2, 2.6). |
| MERS at `atlas_w + 1` | One descriptor serves both color and MERS; pairs color/MERS layers (4.1). |
| `placement` (`0..23`) is a shared CPU/GPU contract; mesher is orientation-aware | Directional culling rules, light/AO sampling, and UV-lock all need the world face via `placementFaceMap`. Scale/translation bake in-place into pre-allocated `CubeStruct` slots (or overflow to a top pack chain link only if a child pack increases model cube count) (2.8, 5.6). |
| No automatic flush-face culling for transformed geometry | Pack author expresses it through culling rules; engine stores only `placement` (2.8). |
| Separate slab allocator for translucent pass | Translucent quads cannot interleave with opaque quads; uses its own `BlockAllocator` and draw call (3.1). |
| GPU compute relight pass for lighting updates | Rewrites `QuadStruct` Words 2 & 3 lighting bits (`0..23`) in-place in VRAM on light changes (preserving `corner_ao` and `random_offset_id`); avoids remeshing and allows dropping the 32 MB CPU `quadBuffer` mirror (3.7). |
| Pack stack changes always remesh; no GPU override table | `texture_id` indirection is strictly for atlas-internal relocation; pack changes patch volatile foreign keys via `bindToRp()` and remesh (5.1, 5.6). |
| Single-buffer `AtlasTileRegistry` (`tile.length === 1` vs `2N`) + parse-time `textures: [...]` flattening | Registering `textures: [...]` array elements by basename eliminates `variantId`, `variationStorage`, negative Int16 sign-extension, and `AtlasTileDelta` (5.3). |
| Resident pack slices + volatile foreign-key in-place mutation via IndexedDB Relocation Table | Avoids Minecraft's multi-second VFS atlas re-stitching on pack toggle/reorder and enables per-pack binary IndexedDB caching. Patching `texture_id`, `tile_id`, `modelId`, and `cullingId` in-place via `(localOffset, symbol)[]` keeps `BlockPermutation` 100% non-volatile and RAM string-free (5.6, 5.8). |
| Binary `ComponentRegistries` with static header (`perm[0..5]`) and sparse bitmask tail (`perm[6+]`) | Eliminates strings and `BakedGeometry` in RAM; deduplicates `Geometry`, `MaterialInstances`, and `Transformation` across permutations; gives hot loops (`0..5`) zero-popcount direct indexing while supporting unbounded custom components via `prefixPopCount + popcount32` (5.8). |
| Entity rendering via direct `CubeStruct` vertex pulling + CPU `uBoneMatrices` | Entities do not face-cull against voxel neighbors; pulling 24 verts/cube directly from `CubeStruct` and multiplying by CPU-evaluated `mat4x3` bone matrices reuses `.geo.json` parsing and draws entities in a single instanced call without `THREE.SkinnedMesh` (6.1). |

## 10. Open Questions and TODOs

- [ ] **Code fix:** Rename `a_framae_cnt` -> `a_frame_cnt` in `texture.ts` and `textureMapper.ts`.
- [ ] **Code fix:** Update `QuadStruct` (`uv_rotation`, `6 b + 6 b` smooth corner light across Word 2 & Word 3, remove `ambient_occlusion`) and `TextureStruct` (`tile_width`, `tile_height`, 8-bit `ambient_occlusion`) in `packing_schemas/` (2.1, 2.3).
- [ ] **Code fix:** Add `x + width <= this.occupancy.x && y + height <= this.occupancy.y` bounds check to `AtlasBuilder.fits()` (4.1).
- [ ] **Code fix:** Simplify `AtlasTileRegistry` to a single `VariableBufferStorageUnit<Uint16Array>` and flatten `textures: [...]` arrays by basename in `TextureMapper` (5.3).
- [ ] **Arch impl:** Implement binary `ComponentRegistries`, `BlockPermutation` static header (`0..5`) + sparse tail (`6+`), and IndexedDB Relocation Table patching in `bindToRp()` (5.6, 5.8).
- [ ] **Preprocessor:** Integrate `PrismarineJS/minecraft-data` (`blocks.json` + `blockCollisionShapes.json`) into `scripts/preprocess-rp.mjs` to replace regex archetypes (5.7).
- [ ] **Verify:** `ChunkDataStruct` 16 B stride in WGSL (add explicit 4th `u32` field) and benchmark Instanced Quad Pages vs. 1-draw-per-chunk (2.4).
- [ ] **Decide:** Scaled/signed UV encoding (`uv_step` global vs. per-cube in `CubeStruct` byte 43) (2.2) and mirrored model bit in `placement` (2.8).
- [ ] **Future features:** Translucent pass sorting/OIT (3.1), GPU compute relight pass (3.7), physical `DataArrayTexture` reallocation on growth (5.2), Entity `CubeStruct` + bone matrix pass (6.1), LOD meshing (3.5).

