import { AtlasWorkerBand } from "../parsers/textureMapper";
import { RegistryDelta, RegistryName } from "../registry";

export const enum WorkerEventType {
    PARSE_RESOURCE_PACK = "PARSE_RESOURCE_PACK",
    RESOURCE_PACK_PARSED = "RESOURCE_PACK_PARSED",
}

export interface WorkerRequest {
    type: WorkerEventType;
    packUrl?: string;
    zipBuffer: ArrayBuffer;
    useMers?: boolean;
}

export interface WorkerResponse {
    type: WorkerEventType;
    packUrl?: string;
    deltas: RegistryDelta[];
    unlinked: Map<RegistryName, unknown[]>;
    atlasBands: AtlasWorkerBand[];
}
    

export class WorkerEntryPoint {
    private static instance: WorkerEntryPoint | null = null;
    private worker!: Worker;
    private activePromise: Promise<any> | null = null; // The transaction lock

    private constructor() {
        this.initWorker();
    }

    /**
     * Retrieves the single persistent WorkerEntryPoint instance
     */
    public static getInstance(): WorkerEntryPoint {
        return this.instance ??= new WorkerEntryPoint();
    }

    /**
     * Initializes the background Web Worker once
     */
    private initWorker() {
        this.worker = new Worker(
            new URL("./workerMain.ts", import.meta.url),
            { type: "module" }
        );
    }

    /**
     * Dispatches pack ZIP to worker to parse assets in isolation and return deltas.
     */
    public async parsePackToDeltas(zipBuffer: ArrayBuffer, packUrl?: string) {
        while (this.activePromise) {
            await this.activePromise;
        }

        const promise = new Promise<WorkerResponse>((resolve, reject) => {
            const request = {
                type: WorkerEventType.PARSE_RESOURCE_PACK,
                packUrl,
                zipBuffer
            };

            this.worker.postMessage(request, [zipBuffer]);

            this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
                this.activePromise = null;
                resolve(event.data);
            };

            this.worker.onerror = (error) => {
                this.activePromise = null;
                reject(error);
            };
        });

        this.activePromise = promise;
        return promise;
    }
}
