import { BinaryBlockPermutation } from "@engine/block/ecs";
import { DataViewPacker } from "bitpacker";
import * as Constants from "../resource_manager/constants";
import { QuadStruct } from "../resource_manager/packing_schemas/rp";
import { CORE_REGISTRIES, Registry, resolveAtlasTileTextureId } from "../resource_manager/registry";
import type { BlockModel } from "../resource_manager/rp_registries/blockModelRegistry";
import { CullingMode } from "../resource_manager/rp_registries/cullingRegistry";
import type { VariableBufferStorageUnit } from "../resource_manager/storage";
import Faces from "../utils/faces";
import { World } from "../world";
import { Chunk } from "./chunk";

const stride = QuadStruct.bucketStride * 4; // 4 bytes per uint32
const clearSideBits = ~((1 << 0) | (1 << (Constants.CHUNK_SIZE + 1)));

export class ChunkMesher {
    public chunk!: Chunk;
    public world!: World;

    chunkNeighbors: (Chunk | undefined)[] = [];

    private writePointer = 0;
    quadBuffer = new Uint32Array(Constants.INITIAL_QUAD_BUFFER_SIZE / 4);
    packer = new DataViewPacker(QuadStruct, false);
    view = this.packer.view;

    axisBuffers = new Array(Constants.MESHING_LAYERS_MAX * 3 * 256);
    cullingLayerToBufferAxis = new Map<number, number>();

    palletToAxisBuffer: number[] = [];
    specialCullingPositions: number[] = [];

    private tileStorage!: VariableBufferStorageUnit<Uint16Array, any>;
    private matStorage!: VariableBufferStorageUnit<Uint16Array, any>;
    private geoReg!: Registry<any, any>;
    private modelReg!: Registry<BlockModel, any>;

    chunkX = 0;
    chunkY = 0;
    chunkZ = 0;

    constructor() {
        this.packer.setBuffer(this.quadBuffer.buffer);
    }

    setChunk(chunk: Chunk) {
        this.chunk = chunk;
        this.world = chunk.world;
        this.chunkNeighbors = this.world.chunkManager.getChunkNeighbors(chunk);

        this.axisBuffers.fill(0);
        this.cullingLayerToBufferAxis.clear();
        this.palletToAxisBuffer = new Array(chunk.pallet.size).fill(-1);

        this.specialCullingPositions = [];

        const wCtx = this.world.registryContext;
        const aCtx = this.world.assetContext;
        this.tileStorage = wCtx.getRegistryByName(CORE_REGISTRIES.ATLAS_TILES)!.storage as VariableBufferStorageUnit<Uint16Array, any>;
        this.matStorage = wCtx.getRegistryByName(CORE_REGISTRIES.MATERIAL_INSTANCES_COMPONENT)!.storage as VariableBufferStorageUnit<Uint16Array, any>;
        this.geoReg = wCtx.getRegistryByName(CORE_REGISTRIES.GEOMETRY_COMPONENT)!;
        this.modelReg = aCtx.getRegistryByName<BlockModel>(CORE_REGISTRIES.BLOCK_MODELS)!;

        this.chunkX = chunk.worldPosition[0] * Constants.CHUNK_SIZE;
        this.chunkY = chunk.worldPosition[1] * Constants.CHUNK_SIZE;
        this.chunkZ = chunk.worldPosition[2] * Constants.CHUNK_SIZE;

        this.writePointer = 0;
        this.packer.byteOffset = 0;
    }

    private isSolidBlock(perm: BinaryBlockPermutation | undefined): { solid: boolean; cullingLayer: number } {
        if (!perm) return { solid: false, cullingLayer: 0 };
        const geoId = perm.geometryId;
        if (geoId === 0) {
            return { solid: true, cullingLayer: 0 };
        }
        const geo = this.geoReg.storage.get(geoId);
        const isSolid = geo.culling_id === CullingMode.FULL_OPAQUE || geo.culling_id === CullingMode.FULL_LAYER || geo.model_id === 0;
        return { solid: isSolid, cullingLayer: geo.culling_layer };
    }

    createCullingLayerMapping() {
        for (let i = 1; i < this.chunk.pallet.size; i++) {
            const permutation = this.chunk.pallet.getPermutation(i);
            const { solid, cullingLayer } = this.isSolidBlock(permutation);
            if (!solid) continue;

            let axisBufferIndex = this.cullingLayerToBufferAxis.get(cullingLayer);
            if (axisBufferIndex === undefined) {
                axisBufferIndex = this.cullingLayerToBufferAxis.size;
                this.cullingLayerToBufferAxis.set(cullingLayer, axisBufferIndex);
            }

            this.palletToAxisBuffer[i] = axisBufferIndex;
        }
    }

    sliceChunk() {
        const step = Constants.CHUNK_SIZE ** 2;
        const chunk = this.chunk;

        for (let x = 0; x < Constants.CHUNK_SIZE; x++) {
            for (let y = 0; y < Constants.CHUNK_SIZE; y++) {
                for (let z = 0; z < Constants.CHUNK_SIZE; z++) {
                    const palletId = chunk.data!.get(x, y, z);
                    if (!palletId) continue;

                    const axisBufferIndex = this.palletToAxisBuffer[palletId];
                    if (axisBufferIndex === -1) {
                        this.specialCullingPositions.push(Chunk.compressPosition(x, y, z));
                        continue;
                    }

                    const baseOffset = axisBufferIndex * step * 3;
                    this.axisBuffers[baseOffset + y * Constants.CHUNK_SIZE + z] |= 1 << (x + 1);
                    this.axisBuffers[baseOffset + step + x * Constants.CHUNK_SIZE + z] |= 1 << (y + 1);
                    this.axisBuffers[baseOffset + step * 2 + x * Constants.CHUNK_SIZE + y] |= 1 << (z + 1);
                }
            }
        }
    }

    completeWithNeighbours() {
        const step = Constants.CHUNK_SIZE ** 2;

        for (let u = 0; u < Constants.CHUNK_SIZE; u++) {
            for (let v = 0; v < Constants.CHUNK_SIZE; v++) {
                for (let axis = 0; axis < 3; axis++) {
                    const chunkPosNeighbor = this.chunkNeighbors[axis];
                    const chunkNegNeighbor = this.chunkNeighbors[Faces.opposite(axis)];

                    const pos: [number, number, number] = [0, 0, 0];

                    if (chunkPosNeighbor) {
                        if (axis === 0) { pos[0] = 0; pos[1] = u; pos[2] = v; }
                        else if (axis === 1) { pos[0] = u; pos[1] = 0; pos[2] = v; }
                        else { pos[0] = u; pos[1] = v; pos[2] = 0; }

                        const palletNeighbor = chunkPosNeighbor.getPallet(pos[0], pos[1], pos[2]);
                        if (palletNeighbor) {
                            const { solid, cullingLayer } = this.isSolidBlock(chunkPosNeighbor.pallet.getPermutation(palletNeighbor));
                            if (solid) {
                                if (!this.cullingLayerToBufferAxis.has(cullingLayer)) {
                                    this.cullingLayerToBufferAxis.set(cullingLayer, this.cullingLayerToBufferAxis.size);
                                }
                                const axisBufferIndex = this.cullingLayerToBufferAxis.get(cullingLayer)!;
                                const baseOffset = axisBufferIndex * step * 3;
                                this.axisBuffers[baseOffset + step * axis + u * Constants.CHUNK_SIZE + v] |= (1 << (Constants.CHUNK_SIZE + 1));
                            }
                        }
                    }

                    if (chunkNegNeighbor) {
                        if (axis === 0) { pos[0] = Constants.CHUNK_SIZE - 1; pos[1] = u; pos[2] = v; }
                        else if (axis === 1) { pos[0] = u; pos[1] = Constants.CHUNK_SIZE - 1; pos[2] = v; }
                        else { pos[0] = u; pos[1] = v; pos[2] = Constants.CHUNK_SIZE - 1; }

                        const palletNeighbor = chunkNegNeighbor.getPallet(pos[0], pos[1], pos[2]);
                        if (palletNeighbor) {
                            const { solid, cullingLayer } = this.isSolidBlock(chunkNegNeighbor.pallet.getPermutation(palletNeighbor));
                            if (solid) {
                                if (!this.cullingLayerToBufferAxis.has(cullingLayer)) {
                                    this.cullingLayerToBufferAxis.set(cullingLayer, this.cullingLayerToBufferAxis.size);
                                }
                                const axisBufferIndex = this.cullingLayerToBufferAxis.get(cullingLayer)!;
                                const baseOffset = axisBufferIndex * step * 3;
                                this.axisBuffers[baseOffset + step * axis + u * Constants.CHUNK_SIZE + v] |= (1 << 0);
                            }
                        }
                    }
                }
            }
        }
    }

    cullLayer(layerId: number) {
        const step = Constants.CHUNK_SIZE ** 2;
        const baseOffset = layerId * step * 3;

        for (let axis = 0; axis < 3; axis++) {
            const positiveFace = axis;
            const negativeFace = Faces.opposite(axis);

            for (let i = 0; i < Constants.CHUNK_SIZE ** 2; i++) {
                const slice = this.axisBuffers[baseOffset + step * axis + i];
                if (slice === 0) continue;

                const u = Math.floor(i / Constants.CHUNK_SIZE);
                const v = i % Constants.CHUNK_SIZE;

                const negativeFaces = slice & ~(slice << 1);
                const positiveFaces = slice & ~(slice >> 1);

                if (negativeFaces) {
                    const chunkNegativeFaces = (negativeFaces & clearSideBits) >>> 1;
                    if (chunkNegativeFaces) {
                        this.unwrapSlice(chunkNegativeFaces, axis, negativeFace, u, v);
                    }
                }

                if (positiveFaces) {
                    const chunkPositiveFaces = (positiveFaces & clearSideBits) >>> 1;
                    if (chunkPositiveFaces) {
                        this.unwrapSlice(chunkPositiveFaces, axis, positiveFace, u, v);
                    }
                }
            }
        }
    }

    unwrapSlice(slice: number, axis: number, face: number, u: number, v: number) {
        let location = 31;

        while (slice) {
            const leadingZeros = Math.clz32(slice);
            location -= leadingZeros;
            slice <<= leadingZeros;

            let x = 0, y = 0, z = 0;
            if (axis === 0) { x = location; y = u; z = v; }
            else if (axis === 1) { x = u; y = location; z = v; }
            else { x = u; y = v; z = location; }

            this.pushBlockQuad(x, y, z, face);

            slice <<= 1;
            location--;
        }
    }

    cullSpecialPositions() {
        for (const compressedPosition of this.specialCullingPositions) {
            const x = compressedPosition & 0xF;
            const z = (compressedPosition >> 4) & 0xF;
            const y = (compressedPosition >> 8) & 0xF;

            this.pushModelQuads(x, y, z);
        }
    }

    pushBlockQuad(x: number, y: number, z: number, face: number) {
        const perm = this.chunk.getPermutation(x, y, z)!;
        const geo = this.geoReg.storage.get(perm.geometryId);
        const model = this.modelReg.storage.get(geo.model_id);
        const cubeId = model.boneData[0]?.cubeStartId ?? 0;

        const matOffset = perm.materialInstancesId;
        const tileId = matOffset > 0 ? this.matStorage.get(matOffset + 1 + face) : 0;

        const worldX = this.chunkX + x;
        const worldY = this.chunkY + y;
        const worldZ = this.chunkZ + z;

        const view = this.packer.view;
        view.x = x;
        view.y = y;
        view.z = z;
        view.normal = face;
        view.geometry_id = cubeId;
        view.texture_id = resolveAtlasTileTextureId(this.tileStorage, tileId, worldX, worldY, worldZ);

        this.writePointer += stride;
        this.packer.byteOffset = this.writePointer;
    }

    pushModelQuads(x: number, y: number, z: number) {
        const perm = this.chunk.getPermutation(x, y, z)!;
        const geo = this.geoReg.storage.get(perm.geometryId);
        const model = this.modelReg.storage.get(geo.model_id);

        const boneVisMask = geo.bone_visibility_mask;
        const matOffset = perm.materialInstancesId;
        const worldX = this.chunkX + x;
        const worldY = this.chunkY + y;
        const worldZ = this.chunkZ + z;
        const view = this.packer.view;

        let cubeOrdinal = 0;
        for (let b = 0; b < model.boneData.length; b++) {
            const bone = model.boneData[b];
            if (b < 16 && (boneVisMask & (1 << b)) === 0) {
                cubeOrdinal += bone.cubeCount;
                continue;
            }

            for (let c = 0; c < bone.cubeCount; c++) {
                const cubeId = bone.cubeStartId + c;
                const faceBase = matOffset + 1 + cubeOrdinal * 6;

                for (let face = 0; face < 6; face++) {
                    const tileId = matOffset > 0 ? this.matStorage.get(faceBase + face) : 0;
                    view.x = x;
                    view.y = y;
                    view.z = z;
                    view.normal = face;
                    view.geometry_id = cubeId;
                    view.texture_id = resolveAtlasTileTextureId(this.tileStorage, tileId, worldX, worldY, worldZ);

                    this.writePointer += stride;
                    this.packer.byteOffset = this.writePointer;
                }
                cubeOrdinal++;
            }
        }
    }

    mesh() {
        this.writePointer = 0;
        if (!this.chunk || !this.chunk.data) {
            return new Uint32Array(0);
        }

        this.createCullingLayerMapping();
        this.sliceChunk();
        this.completeWithNeighbours();

        for (const axisBufferIndex of this.cullingLayerToBufferAxis.values()) {
            this.cullLayer(axisBufferIndex);
        }

        this.cullSpecialPositions();

        return new Uint32Array(this.quadBuffer.buffer, 0, this.writePointer / 4);
    }
}
