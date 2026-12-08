// Shared with the existing H5. The marker is random and never authenticates a request.
let opened: Promise<IDBDatabase> | undefined;
let channel: BroadcastChannel | undefined;

function database(): Promise<IDBDatabase> {
  if (!opened) {
    opened = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('srvf-h5-session-generation', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('generation');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      opened = undefined;
      throw error;
    });
  }
  return opened;
}

export async function readGeneration(): Promise<string> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction('generation').objectStore('generation').get('current');
    request.onsuccess = () => resolve(request.result ?? '');
    request.onerror = () => reject(request.error);
  });
}

export async function writeGeneration(marker: string): Promise<void> {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('generation', 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore('generation').put(marker, 'current');
  });
  channel?.postMessage('changed');
}

export function onGenerationChanged(notify: () => void): void {
  if (typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel('srvf-h5-generation');
  channel.onmessage = notify;
}
