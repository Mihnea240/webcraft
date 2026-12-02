import { extractHeaders } from "@engine/utils/decoders";
import { CullingMapper } from "../parsers/cullingMapper";
import { EcsBlockMapper } from "../parsers/ecsBlockMapper";
import { GeometryMapper } from "../parsers/geometryMapper";
import { TextureMapper } from "../parsers/textureMapper";
import { PackBuilder, registerDefaultRegistries } from "../registry";
import { WorkerEventType, WorkerRequest, WorkerResponse } from "./main";

registerDefaultRegistries();

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const request = event.data;

    if (request.type === WorkerEventType.PARSE_RESOURCE_PACK) {
        try {
            parseResourcePack(request.zipBuffer, request.packUrl, request.useMers);
        } catch (error) {
            console.error("Worker resource extraction failed:", error);
            throw error;
        }
    }
};

function parseResourcePack(zipBuffer: ArrayBuffer, packUrl?: string, useMers: boolean = false) {
    const pack = new PackBuilder();
    const headers = extractHeaders(zipBuffer);

    console.time("[Worker] textures");
    const textureMapper = new TextureMapper(zipBuffer, headers, pack, useMers);
    textureMapper.parse();
    const atlasBands = textureMapper.extractAtlasBands();
    console.timeEnd("[Worker] textures");

    console.time("[Worker] geometry");
    const geometryMapper = new GeometryMapper(zipBuffer, headers, pack);
    geometryMapper.parse();
    console.timeEnd("[Worker] geometry");

    const cullingMapper = new CullingMapper(zipBuffer, headers, pack);
    cullingMapper.parse();

    const blockMapper = new EcsBlockMapper(pack);
    blockMapper.parseFromZip(zipBuffer, headers);

    const deltas = pack.extractDeltas();
    const transferables: ArrayBuffer[] = [];
    for (const delta of deltas) {
        if (delta.buffer) transferables.push(delta.buffer);
    }
    for (const band of atlasBands) {
        transferables.push(band.colorBuffer);
        if (band.mersBuffer) transferables.push(band.mersBuffer);
    }

    const response: WorkerResponse = {
        type: WorkerEventType.RESOURCE_PACK_PARSED,
        packUrl,
        deltas,
        unlinked: pack.unlinked,
        atlasBands,
    };

    self.postMessage(response, { transfer: transferables });
}
