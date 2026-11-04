export const enum WorkerEventType {
    PARSE_RESOURCE_PACK = "PARSE_RESOURCE_PACK",
    RESOURCE_PACK_PARSED = "RESOURCE_PACK_PARSED",
}

export interface WorkerRequest {
    type: WorkerEventType.PARSE_RESOURCE_PACK;
    packUrl?: string;
    zipBuffer: ArrayBuffer;
}

export interface WorkerResponse {
    type: WorkerEventType.RESOURCE_PACK_PARSED;
    packUrl?: string;
    deltas: Record<string, any>;
    buffers: ArrayBuffer[];
}
