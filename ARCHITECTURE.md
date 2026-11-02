# WebCraft Engine Architecture

WebCraft is a high-performance Bedrock-compatible voxel engine designed for the web, powered by WebGPU and Three.js TSL (Node Material system).

---

## 1. High-Level System Architecture & Data Flow

```
[ Bedrock Resource Pack (.zip) ]
      │
      ├──> TextureMapper ──> 3D Texture Atlas (2048x2048xN) + TextureStruct Storage Buffer
      └──> GeometryMapper ──> CubeStruct Storage Buffer (48B per cube element)
                                      │
[ World / Chunk Data (Palette) ]      │
      │                               │
      └──> ChunkMesher (CPU) ─────────┤
               │                      │
               ▼                      ▼
      [ QuadStruct Storage Buffer (16B per quad) ]
               │
               ▼
      [ Terrain Vertex Shader (TSL / WGSL) ]
        - Indexed Vertex Pulling (IVP) via vertexIndex >> 2
        - Concurrent fetch: CubeStruct & TextureStruct
        - Placement orientation (chiral octahedral group LUT)
        - Deterministic world position hash for natural foliage jitter
        - Branchless 2-bit UV rotation via index shifting
        - Per-vertex lighting, AO, face dimming & biome tint (vColor)
               │
               ▼
      [ Fragment Shader ]
        - Samples 3D Texture Atlas (u, v, layer)
        - Multiplies by interpolated vertex color (vColor)
        - Linear color-space transfer (sRGBTransferEOTF) to output
```

---

## 2. Resource Architecture & The Registry Subsystem

The engine decouples game asset parsing, memory storage, and GPU submission through flat, strongly-typed registries. 

### A. Registry-to-Registry Dependency Graph

Asset definitions connect through explicit foreign-key relationships down to GPU storage buffers:

```mermaid
graph TD
    classDef tex fill:#1e3a5f,stroke:#4a90e2,stroke-width:2px,color:#fff;
    classDef geo fill:#3d2b1f,stroke:#d4883b,stroke-width:2px,color:#fff;
    classDef blk fill:#1b4d3e,stroke:#2ecc71,stroke-width:2px,color:#fff;
    classDef cull fill:#4a235a,stroke:#bb8fce,stroke-width:2px,color:#fff;
    classDef consumer fill:#2c3e50,stroke:#95a5a6,stroke-width:2px,color:#fff;

    AR["AtlasRegistry<br/><b>atlasBuffer: ArrayBuffer</b><br/>Continuous 2048x2048xN RGBA"]:::tex
    BTR["BlockTextureRegistry<br/><b>TextureStruct (8B)</b><br/>atlas_u, atlas_v, atlas_w"]:::tex
    ATR["AtlasTileRegistry<br/><b>Uint16Array + variationStorage</b><br/>Maps tile name -> texture_id(s)"]:::tex

    CGR["CubeGeometryRegistry<br/><b>CubeStruct (48B)</b><br/>Rot, Scale, Offset, 6 Face UVs"]:::geo
    BMR["BlockModelRegistry<br/><b>BlockModel</b><br/>Bone hierarchy & visible bounds"]:::geo

    CLR["CullingLayerRegistry<br/><b>Layer names & IDs</b>"]:::cull
    CR["CullingRegistry<br/><b>Occlusion & neighbor culling rules</b>"]:::cull

    BTYR["BlockTypeRegistry<br/><b>BlockType</b><br/>Components: Geometry, Materials"]:::blk
    BPR["BlockPermutationRegistry<br/><b>BlockPermutation</b><br/>Bakes into BakedGeometry"]:::blk

    CMR["ChunkRenderRegistry & Mesher<br/><b>quadsStorageNode (16B QuadStruct)</b><br/>Bakes geometry_id + texture_id into quads"]:::consumer

    %% Direct Foreign Keys
    BTR -->|atlas_w (layer index in 3D array)| AR
    ATR -->|texture_id (direct or variationStorage)| BTR
    BMR -->|cubeStartId + cubeCount| CGR

    BTYR -.->|modelId (BlockGeometry)| BMR
    BTYR -.->|cullingLayerId / cullingId| CLR
    BTYR -.->|cullingLayerId / cullingId| CR
    BTYR -.->|tiles [tileId] (BlockMaterialInstances)| ATR

    BPR -->|Inherits definition & components| BTYR
    BPR -->|cubeId (baked in BakedGeometry)| CGR
    BPR -->|faceTileIds [6] (baked per face)| ATR

    CMR -->|Reads permutation by descriptor| BPR
    CMR -->|Pulls cubeId -> geometry_id| CGR
    CMR -->|Calls getTextureId(faceTileId) -> texture_id| ATR
```

### B. Functional Registry Domains

| Domain | Registry | Backing Storage | Foreign Keys / Pointers Held |
| :--- | :--- | :--- | :--- |
| **Texture** | `AtlasRegistry` | `ArrayBuffer` ($2048 \times 2048 \times N \times 4\text{ B}$) | None (pure data sink) |
| | `BlockTextureRegistry` | `BufferStorageUnit<TextureStruct>` | `atlas_w` $\to$ `AtlasRegistry` layer index |
| | `AtlasTileRegistry` | `VariableBufferStorageUnit<Uint16Array>` | `texture_id` $\to$ `BlockTextureRegistry` |
| **Geometry** | `CubeGeometryRegistry` | `BufferStorageUnit<CubeStruct>` | None (local relative cube coordinates) |
| | `BlockModelRegistry` | `ArrayStorageUnit<BlockModel>` | `cubeStartId`, `cubeCount` $\to$ `CubeGeometryRegistry` |
| **Culling** | `CullingLayerRegistry` / `CullingRegistry` | Fast lookup arrays / bitsets | Numeric rule flags |
| **Block Junction** | `BlockTypeRegistry` | `ArrayStorageUnit<BlockType>` | `modelId` $\to$ `BMR`, `tileId` $\to$ `ATR`, `cullingId` $\to$ `CR` |
| | `BlockPermutationRegistry` | `ArrayStorageUnit<BlockPermutation>` | Bakes `cubeId` $\to$ `CGR` and `faceTileIds[6]` $\to$ `ATR` |
| **Consumer** | `ChunkRenderRegistry` & `ChunkMesher` | `BufferStorageUnit<ChunkDataStruct>` | Writes `geometry_id` (`CGR`) & `texture_id` (`BTR`) to quads |

### C. The Indirection Shield (VRAM Mesh Stability)
Because chunk quads store only `texture_id` (a pointer to `BlockTextureRegistry`) rather than baked UV coordinates:
- Relocating, defragmenting, or shifting rows in the atlas updates **only** `TextureStruct.atlas_u`, `atlas_v`, and `atlas_w`.
- `AtlasTileRegistry`, `BlockPermutationRegistry`, and `CubeGeometryRegistry` remain completely untouched.
- **Active chunk meshes in GPU VRAM do not need to be remeshed**. The GPU vertex shader immediately pulls the updated atlas coordinates from `texturesStorageNode` on the next frame with zero CPU meshing overhead.

---

## 3. Multi-Pack Architecture & Cascading Pipeline

Resource packs support modularity, hot-swapping, and multi-world reuse through a prototype inheritance chain matching Bedrock's priority stack.

### A. Cascading Prototype Hierarchy (`ResourcePack.linkedClone`)
```
[ Base Vanilla Pack ]  <── (parent) ──  [ High-Res Textures ]  <── (parent) ──  [ Custom Addon ]
(Root Registries)                      (Derived Registries)                     (Leaf Active Head)
```
- **Prototype Delegation**: `pack.linkedClone(newUrl)` creates lightweight derived registries pointing to the parent.
- **Shadowed $O(1)$ Resolution**: `child.keyToId(key)` checks the child pack's local `keyToIdMap` first; on miss, it delegates to `parent.keyToId(key)`.
- **Context Isolation**: Multiple worlds can anchor to different nodes in the pack chain simultaneously, enabling resource reuse across worlds without re-parsing or duplicating data.

### B. Continuous Append-Only Memory Model
All GPU-bound buffers (atlas layers, `TextureStruct`, `CubeStruct`) operate in flat, continuous, append-only linear memory:
1. **Monotonic Allocation**:
   - Pack 0 writes layers $[0 .. L_0 - 1]$ and descriptor IDs $[0 .. D_0 - 1]$.
   - Pack 1 appends layers $[L_0 .. L_0 + L_1 - 1]$ and descriptor IDs $[D_0 .. D_0 + D_1 - 1]$.
2. **Immutable Past Slots**: Pre-existing data in parent layers and buffers is never overwritten or shifted in-place.
3. **Key Shadowing**: Overriding an existing block (e.g. cobblestone) does not mutate the parent's texture in layer 0. The child pack appends its new texture and maps `"cobblestone" \to \text{newId}` locally. Removing the child pack instantly un-shadows `"cobblestone"` back to the base ID with zero patching.

### C. Hot-Swapping & Pack Removal Strategy
- **LIFO Removal (Top of Stack)**: When the active head pack is detached, the registry write pointer and texture array depth truncate back down to the parent's boundary.
- **Non-LIFO Removal (Fast Replay from Cache)**: Because compaction of linear buffers invalidates baked IDs and forces full world remeshes, intermediate pack removal is resolved by resetting the registries and sequentially re-applying the remaining active pack deltas from the IndexedDB cache ($< 50\text{ms}$).
- **Selective Chunk Remeshing**: Whenever the active pack hierarchy changes, `world.chunkManager.remeshAllChunks()` marks dirty chunks to query the updated `keyToId` mappings and re-emit quads.

---

## 4. Texture Atlas Architecture (1D Continuous Row Space)

### A. Continuous 1D Row Space
The 3D texture atlas ($2048 \times 2048 \times N$) is structured as a contiguous 1D array of horizontal tile row bands:
- Standard 16px tile band height (with 8px padding): $32\text{px}$.
- Row byte stride: $2048\text{px} \times 32\text{px} \times 4\text{ B} = 262,144\text{ Bytes} = 256\text{ KB}$.
- Each 2048x2048 layer holds $\frac{2048}{32} = 64$ rows.
- Total row slots across $N$ layers $= 64 \times N$.

Mapping any global row index to coordinates:
$$\text{atlas\_w} = \left\lfloor \frac{\text{globalRow}}{64} \right\rfloor, \quad \text{localRow} = \text{globalRow} \pmod{64}, \quad \text{atlas\_v} = \text{localRow} \times 32\text{px}$$

### B. WebGPU Multi-Layer Upload Behavior
- **Same-Box Uploads**: A single `device.queue.writeTexture()` call can upload across multiple layers (`depthOrArrayLayers > 1`) **only** if all affected layers share the exact same $(x, y)$ bounding box (e.g. uploading full layers from $Y=0$ to $Y=2048$).
- **Layer Boundary Spanning**: If a pack allocation spans across a layer boundary (e.g. Layer 0 rows 50..63 and Layer 1 rows 0..15), WebGPU requires **two separate `writeTexture` calls** because their $(x, y)$ footprints differ.

### C. Hardware Layer Boundary Invariant
- A `texture_2d_array` in GPU silicon does not filter across layer slices $W$.
- **Hard Rule**: An individual texture tile ($16\times 16, 32\times 32, 64\times 64$) must **never** be placed across a 64-row boundary. If a multi-row texture does not fit in the remaining rows of the current layer, the stitcher must advance to row 0 of the next layer.

---

## 5. Storage Buffer Contracts

All vertex data is pulled dynamically from storage buffers rather than traditional vertex attributes (Programmable Pulling). Every struct aligns cleanly to 32-bit words and 16-byte boundaries:

| Buffer Node | Schema | Word Stride | Byte Stride | WGSL Binding Type | Content |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `quadsStorageNode` | `QuadStruct` | 4 u32s | 16 Bytes | `array<vec4<u32>>` | Per-quad voxel position $(x,y,z)$, normal, `geometry_id`, `texture_id`, AO/lighting |
| `cubesStorageNode` | `CubeStruct` | 12 u32s | 48 Bytes | `array<CubeStruct>` | Static cube geometry: rotation quaternion, Float16 scale/offset, 6 face UV rects |
| `texturesStorageNode` | `TextureStruct` | 2 u32s | 8 Bytes | `array<vec2<u32>>` | Global atlas $(u, v, w)$ coordinates, mip/frame animation metadata |
| `chunksStorageNode` | `ChunkDataStruct` | 4 u32s | 16 Bytes | `array<ChunkDataStruct>` | Chunk world coordinates and metadata |

---

## 6. Chunk & Meshing Subsystem

### A. Paletted Voxel Storage
- Voxels within a $16 \times 16 \times 16$ chunk are packed into a local palette.
- Palettes map local voxel indices to 32-bit global `BlockDescriptor`s (block type ID + packed state bitfield).

### B. Lightweight CPU Classifier
The CPU mesher is designed as a lightweight classifier, doing zero floating-point matrix math:
- Evaluates visible block faces and writes a single 16-byte `QuadStruct` per quad into a flat buffer.
- **UV Transformation & Locking**: Decides whether a face requires UV-locking or random rotation on the CPU and collapses the decision into a 2-bit `uv_rotation` value ($0=0^\circ, 1=90^\circ, 2=180^\circ, 3=270^\circ$), eliminating branching in the shader.
- **Color & Light Encoding**: Encodes 4-corner ambient occlusion and block/sky light into dedicated packed bitfields.

---

## 7. GPU Rendering Pipeline & Shaders

### A. Vertex Stage (Geometry & Color Assembly)
1. **Parallel Buffer Fetch**: 
   From `quadNode[1u]`, the GPU issues concurrent loads for `CubeStruct` (`geometry_id`) and `TextureStruct` (`texture_id`).
2. **Placement Orientation**:
   Resolved either through pre-rotated model entries in `CubeStruct` or a 24-entry swizzle/sign lookup table representing the chiral octahedral group ($O_h$), eliminating runtime quaternion rotations for axis-aligned blocks.
3. **Deterministic Random Jitter**:
   Positional offsets for natural foliage (tall grass, flowers) are computed entirely in the vertex shader by hashing the global block coordinates:
   $$\text{offset} = \text{hash}(\text{worldX}, \text{worldY}, \text{worldZ}) \times \text{jitterScale}$$
   This requires zero extra VRAM and remains 100% deterministic across chunk boundaries and re-meshes.
4. **Branchless UV Rotation**:
   Rotates the corner UV coordinates by indexing the corner UV lookup table with an offset:
   $$\text{cornerIndex} = (\text{quadVertexIndex} + \text{uv\_rotation}) \ \& \ 3$$
5. **Per-Vertex Lighting, AO & Tint**:
   Color and lighting modulation are calculated **per-vertex in the vertex shader** rather than per-pixel:
   $$\text{vColor} = \text{biomeTint}(\text{tint\_method}) \times \text{faceDimming}(\text{normal}) \times \text{cornerAO} \times \text{cornerLight}$$
   The GPU's hardware rasterizer automatically interpolates `vColor` bilinearly across the face for free, keeping fragment shader ALU minimal.

### B. Fragment Stage (Minimal Pixel Work)
- Samples the 3D texture atlas: `texColor = texture3D(terrainTexture, vUv3D)`.
- Multiplies `texColor.rgb * vColor.rgb` (with optional alpha masking for partially-tinted textures such as grass side blocks).
- Applies `sRGBTransferEOTF` for color-space correct rendering.

---

## 8. Core Invariants & Engineering Rules

1. **Bit Packing Order**: The CPU (`DataViewPacker`) and GPU (`TSLPacker`) must always agree on bit order (`packMsbFirst`).
2. **Buffer Element Sizing**: Statically allocated GPU stub buffers must allocate at least 2 elements (`stride * 2`) so Three.js infers `array<T>` in WGSL rather than a single struct uniform.
3. **Array Struct Serialization**: Three.js's WGSL transpiler does not rewrite inner GLSL vector types inside `array<...>`. Use WGSL-native type strings (e.g. `'array<vec4<u32>, 3>'`) for struct members containing vector arrays.
4. **Relocation Formulas**:
   - `TextureStruct.atlas_w`: $\text{atlas\_w} += \text{targetBaseLayer}$
   - `AtlasTileRegistry` variation pointers: $-\left(\text{offset} + \text{targetBaseVar}\right)$
   - `AtlasTileRegistry` variation `texture_id`: $\text{texture\_id} += \text{targetBaseTexture}$
   - `BlockModel.boneData.cubeStartId`: $\text{cubeStartId} += \text{targetBaseCube}$
   - `BakedGeometry.bakedCubes[].cubeId`: $\text{cubeId} += \text{targetBaseCube}$
   - `BakedGeometry.bakedCubes[].faceTileIds[6]`: $\text{tileId} += \text{targetBaseTile}$

All vertex data is pulled dynamically from storage buffers rather than traditional vertex attributes (Programmable Pulling). Every struct aligns cleanly to 32-bit words and 16-byte boundaries:

| Buffer Node | Schema | Word Stride | Byte Stride | WGSL Binding Type | Content |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `quadsStorageNode` | `QuadStruct` | 4 u32s | 16 Bytes | `array<vec4<u32>>` | Per-quad voxel position $(x,y,z)$, normal, `geometry_id`, `texture_id`, AO/lighting |
| `cubesStorageNode` | `CubeStruct` | 12 u32s | 48 Bytes | `array<CubeStruct>` | Static cube geometry: rotation quaternion, Float16 scale/offset, 6 face UV rects |
| `texturesStorageNode` | `TextureStruct` | 2 u32s | 8 Bytes | `array<vec2<u32>>` | Global atlas $(u, v, w)$ coordinates, mip/frame animation metadata |
| `chunksStorageNode` | `ChunkDataStruct` | 4 u32s | 16 Bytes | `array<ChunkDataStruct>` | Chunk world coordinates and metadata |

---

## 6. Chunk & Meshing Subsystem

### A. Paletted Voxel Storage
- Voxels within a $16 \times 16 \times 16$ chunk are packed into a local palette.
- Palettes map local voxel indices to 32-bit global `BlockDescriptor`s (block type ID + packed state bitfield).

### B. Lightweight CPU Classifier
The CPU mesher is designed as a lightweight classifier, doing zero floating-point matrix math:
- Evaluates visible block faces and writes a single 16-byte `QuadStruct` per quad into a flat buffer.
- **UV Transformation & Locking**: Decides whether a face requires UV-locking or random rotation on the CPU and collapses the decision into a 2-bit `uv_rotation` value ($0=0^\circ, 1=90^\circ, 2=180^\circ, 3=270^\circ$), eliminating branching in the shader.
- **Color & Light Encoding**: Encodes 4-corner ambient occlusion and block/sky light into dedicated packed bitfields.

---

## 7. GPU Rendering Pipeline & Shaders

### A. Vertex Stage (Geometry & Color Assembly)
1. **Parallel Buffer Fetch**: 
   From `quadNode[1u]`, the GPU issues concurrent loads for `CubeStruct` (`geometry_id`) and `TextureStruct` (`texture_id`).
2. **Placement Orientation**:
   Resolved either through pre-rotated model entries in `CubeStruct` or a 24-entry swizzle/sign lookup table representing the chiral octahedral group ($O_h$), eliminating runtime quaternion rotations for axis-aligned blocks.
3. **Deterministic Random Jitter**:
   Positional offsets for natural foliage (tall grass, flowers) are computed entirely in the vertex shader by hashing the global block coordinates:
   $$\text{offset} = \text{hash}(\text{worldX}, \text{worldY}, \text{worldZ}) \times \text{jitterScale}$$
   This requires zero extra VRAM and remains 100% deterministic across chunk boundaries and re-meshes.
4. **Branchless UV Rotation**:
   Rotates the corner UV coordinates by indexing the corner UV lookup table with an offset:
   $$\text{cornerIndex} = (\text{quadVertexIndex} + \text{uv\_rotation}) \ \& \ 3$$
5. **Per-Vertex Lighting, AO & Tint**:
   Color and lighting modulation are calculated **per-vertex in the vertex shader** rather than per-pixel:
   $$\text{vColor} = \text{biomeTint}(\text{tint\_method}) \times \text{faceDimming}(\text{normal}) \times \text{cornerAO} \times \text{cornerLight}$$
   The GPU's hardware rasterizer automatically interpolates `vColor` bilinearly across the face for free, keeping fragment shader ALU minimal.

### B. Fragment Stage (Minimal Pixel Work)
- Samples the 3D texture atlas: `texColor = texture3D(terrainTexture, vUv3D)`.
- Multiplies `texColor.rgb * vColor.rgb` (with optional alpha masking for partially-tinted textures such as grass side blocks).
- Applies `sRGBTransferEOTF` for color-space correct rendering.

---

## 8. Core Invariants & Engineering Rules

1. **Bit Packing Order**: The CPU (`DataViewPacker`) and GPU (`TSLPacker`) must always agree on bit order (`packMsbFirst`).
2. **Buffer Element Sizing**: Statically allocated GPU stub buffers must allocate at least 2 elements (`stride * 2`) so Three.js infers `array<T>` in WGSL rather than a single struct uniform.
3. **Array Struct Serialization**: Three.js's WGSL transpiler does not rewrite inner GLSL vector types inside `array<...>`. Use WGSL-native type strings (e.g. `'array<vec4<u32>, 3>'`) for struct members containing vector arrays.
4. **Relocation Formulas**:
   - `TextureStruct.atlas_w`: $\text{atlas\_w} += \text{targetBaseLayer}$
   - `AtlasTileRegistry` variation pointers: $-\left(\text{offset} + \text{targetBaseVar}\right)$
   - `AtlasTileRegistry` variation `texture_id`: $\text{texture\_id} += \text{targetBaseTexture}$
   - `BlockModel.boneData.cubeStartId`: $\text{cubeStartId} += \text{targetBaseCube}$
   - `BakedGeometry.bakedCubes[].cubeId`: $\text{cubeId} += \text{targetBaseCube}$
   - `BakedGeometry.bakedCubes[].faceTileIds[6]`: $\text{tileId} += \text{targetBaseTile}$

