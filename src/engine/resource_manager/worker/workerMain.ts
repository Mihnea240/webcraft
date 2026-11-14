import { extractHeaders } from "@engine/utils/decoders";
import { ResourcePack } from "../RP";
import { ResourcePackIO } from "../io/resourcePackIO";
import { GeometryMapper } from "../parsers/geometryMapper";
import { TextureMapper } from "../parsers/textureMapper";
import {
    AtlasRegistry,
    AtlasTileRegistry,
    BlockModelRegistry,
    BlockTextureRegistry,
    CubeGeometryRegistry
} from "../rp_registries";
import { WorkerEventType, WorkerRequest, WorkerResponse } from "./main";

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const request = event.data;

    if (request.type === WorkerEventType.PARSE_RESOURCE_PACK) {
        try {
            parseResourcePack(request.zipBuffer, request.packUrl);
        } catch (error) {
            console.error("Worker resource extraction failed:", error);
            throw error;
        }
    }
};

function parseResourcePack(zipBuffer: ArrayBuffer, packUrl?: string) {
    const rp = new ResourcePack(packUrl ?? "");
    const blockTextures = rp.register(new BlockTextureRegistry());
    const atlasTiles = rp.register(new AtlasTileRegistry());
    const atlasLayers = rp.register(new AtlasRegistry());
    const cubeGeometries = rp.register(new CubeGeometryRegistry());
    const blockModels = rp.register(new BlockModelRegistry());

    // 1. Extract ZIP headers once for all mappers
    const headers = extractHeaders(zipBuffer);

    // 2. Run Texture parsing & Atlas building

    console.time("[Worker] textures");

    const textureMapper = new TextureMapper(
        zipBuffer,
        headers,
        blockTextures,
        atlasTiles,
        atlasLayers
    );
    textureMapper.parse();
    console.timeEnd("[Worker] textures");

    // 3. Run Geometry & 3D model parsing

    console.time("[Worker] geometry");
    const geometryMapper = new GeometryMapper(
        zipBuffer,
        headers,
        cubeGeometries,
        blockModels
    );

    geometryMapper.parse();
    console.timeEnd("[Worker] geometry");

    const response: WorkerResponse = {
        type: WorkerEventType.RESOURCE_PACK_PARSED,
        packUrl: packUrl,
        delta: ResourcePackIO.extractRecord(rp)
    };

    // Transfer the delta buffers back to the main thread
    self.postMessage(response, { transfer: response.delta.transferables });
}
