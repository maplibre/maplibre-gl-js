import packageJSON from '../../package.json' with {type: 'json'};
import {type AddProtocolAction, config} from './config.ts';
import {createTrustedScriptURL} from './trusted_types.ts';

import type {default as MaplibreWorker} from '../source/worker.ts';
import type {WorkerSourceConstructor} from '../source/worker_source.ts';
import type {GetResourceResponse, RequestParameters} from './ajax.ts';
import type {ProjectionHandler} from '../source/projection_handler_worker.ts';

export interface WorkerGlobalScopeInterface {
    registerWorkerSource: (sourceName: string, sourceConstructor: WorkerSourceConstructor) => void;
    registerRTLTextPlugin: (_: any) => void;
    addProtocol: (customProtocol: string, loadFn: AddProtocolAction) => void;
    removeProtocol: (customProtocol: string) => void;
    makeRequest: (request: RequestParameters, abortController: AbortController) => Promise<GetResourceResponse<any>>;
    /**
     * @experimental
     * Sets the workers' `ProjectionHandler`, for GeoJSON sources on a map in a registered projection; `null` removes it.
     */
    setProjectionHandler: (handler: ProjectionHandler | null) => void;
    worker: MaplibreWorker;
}

/**
 * Whether the worker URL is on another origin than the document.
 *
 * The document's origin is read from `globalThis.origin`: in a `srcdoc` iframe `location.origin` is
 * the string "null", while the document has the origin of its parent.
 */
function isCrossOrigin(url: string): boolean {
    if (!url) return false;
    const loc = (globalThis as any).location;
    if (!loc) return false;
    const origin = globalThis.origin || loc.origin;
    try {
        return new URL(url, loc.href).origin !== origin;
    } catch {
        return false;
    }
}

/**
 * Creates the worker from a `blob:` URL, and revokes the URL on the worker's first `message` or
 * `error`, once the worker has loaded its script.
 *
 * `new Worker()` returns before the script is fetched, and some browsers, such as Chromium 108 to
 * 110, fail to load the worker when its URL is revoked right after.
 */
function createWorkerFromBlobUrl(blobUrl: string, asModule: boolean): Worker {
    let worker: Worker;
    try {
        worker = createWorker(blobUrl, asModule);
    } catch (e) {
        URL.revokeObjectURL(blobUrl);
        throw e;
    }
    const revoke = () => {
        worker.removeEventListener('message', revoke);
        worker.removeEventListener('error', revoke);
        URL.revokeObjectURL(blobUrl);
    };
    worker.addEventListener('message', revoke);
    worker.addEventListener('error', revoke);
    return worker;
}

/**
 * The URL of the worker bundle next to this module, carrying the package version as a `v` query
 * parameter so that a browser does not serve a worker cached from an older release.
 */
function defaultWorkerUrl(): string {
    const moduleUrl = import.meta.url;
    if (!/^https?:/.test(moduleUrl)) return '';
    const workerName = moduleUrl.endsWith('-dev.mjs')
        ? 'maplibre-gl-worker-dev.mjs'
        : 'maplibre-gl-worker.mjs';
    const url = new URL(`./${workerName}`, moduleUrl);
    url.searchParams.set('v', packageJSON.version);
    return url.href;
}

function isClassicWorkerUrl(url: string): boolean {
    return url.endsWith('.cjs') || url.split(/[?#]/)[0].endsWith('.cjs');
}

function createWorker(url: string, asModule: boolean): Worker {
    const scriptURL = createTrustedScriptURL(url);
    if (asModule) {
        try {
            return new Worker(scriptURL, {type: 'module'});
        } catch (e) {
            console.warn('Module worker not supported, falling back to classic worker', e);
        }
    }
    return new Worker(scriptURL);
}

async function fetchWorkerCode(url: string): Promise<string> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Failed to fetch worker script (${response.status}): ${url}`);
    }
    return response.text();
}

async function fetchAsBlobUrl(url: string): Promise<string> {
    const blob = new Blob([await fetchWorkerCode(url)], {type: 'text/javascript'});
    return URL.createObjectURL(blob);
}

function hasOpaqueOrigin(): boolean {
    return globalThis.origin === 'null';
}

/**
 * On a page with an opaque origin, Chrome doesn't start a module worker from a `blob:` URL, https://issues.chromium.org/issues/40067939
 */
async function fetchAsDataUrl(url: string): Promise<string> {
    return `data:text/javascript;charset=utf-8,${encodeURIComponent(await fetchWorkerCode(url))}`;
}

/**
 * Returns a same-origin `blob:` URL of a module that imports the module worker at `url`, so that a worker on another
 * origin can start from it. `url` is resolved against the document, as {@link isCrossOrigin} resolves it.
 */
function importAsBlobUrl(url: string): string {
    const blob = new Blob([`import ${JSON.stringify(new URL(url, location.href).href)}`], {type: 'text/javascript'});
    return URL.createObjectURL(blob);
}

export async function workerFactory(): Promise<Worker> {
    const url = config.WORKER_URL || defaultWorkerUrl();
    const asModule = !isClassicWorkerUrl(url);

    if (asModule && hasOpaqueOrigin()) {
        return createWorker(await fetchAsDataUrl(url), asModule);
    }

    if (!isCrossOrigin(url)) {
        return createWorker(url, asModule);
    }

    if (asModule) {
        return createWorkerFromBlobUrl(importAsBlobUrl(url), asModule);
    }

    return createWorkerFromBlobUrl(await fetchAsBlobUrl(url), asModule);
}
