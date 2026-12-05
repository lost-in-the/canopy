// Same-origin Web Worker factory compatible with `require-trusted-types-for 'script'`.

interface TrustedTypesPolicy {
  createScriptURL(input: string): unknown;
}

let workerPolicy: TrustedTypesPolicy | null | undefined;

function getWorkerPolicy(): TrustedTypesPolicy | null {
  if (workerPolicy !== undefined) return workerPolicy;
  const tt = (globalThis as any).trustedTypes;
  if (!tt || typeof tt.createPolicy !== 'function') {
    workerPolicy = null;
    return null;
  }
  try {
    workerPolicy = tt.createPolicy('canopy-worker', {
      createScriptURL(input: string) {
        // Strictly restrict to same-origin HTTP(S) URLs
        const resolved = new URL(input, location.href);
        if (resolved.origin !== location.origin) {
          throw new TypeError(`Refusing cross-origin Canopy worker URL: ${resolved.origin}`);
        }
        return resolved.href;
      }
    });
  } catch {
    workerPolicy = null;
  }
  return workerPolicy ?? null;
}

export function createSameOriginWorker(url: string, options?: WorkerOptions): Worker {
  const resolved = new URL(url, location.href);
  if (resolved.origin !== location.origin) {
    throw new DOMException(`Canopy worker must be same-origin (got ${resolved.origin})`, 'SecurityError');
  }
  const policy = getWorkerPolicy();
  const scriptUrl = policy ? policy.createScriptURL(resolved.href) : resolved.href;
  return new Worker(scriptUrl as string | URL, options);
}
