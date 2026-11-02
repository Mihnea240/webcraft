import { WorkerEventType } from "./worker/workerDataProtocol";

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
            new URL("./worker/textureHandler.ts", import.meta.url),
            { type: "module" }
        );
    }

    /**
     * Dispatches pack ZIP to worker to parse assets in isolation and return deltas.
     */
    public async parsePackToDeltas(
        zipBuffer: ArrayBuffer,
        packUrl?: string
    ): Promise<{ deltas: Record<string, any>; buffers: ArrayBuffer[] }> {
        while (this.activePromise) {
            await this.activePromise;
        }

        const promise = new Promise<{ deltas: Record<string, any>; buffers: ArrayBuffer[] }>((resolve, reject) => {
            const request = {
                type: WorkerEventType.PARSE_RESOURCE_PACK,
                packUrl,
                zipBuffer
            };

            this.worker.postMessage(request, [zipBuffer]);

            this.worker.onmessage = (event: MessageEvent<any>) => {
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
