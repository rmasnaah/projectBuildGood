/** IndexedDB storage for the encrypted raw-evidence vault. Only ciphertext and the public key are ever written here. */
import { isRawExpired } from "./evidence-buffer";
import type { SealedSegment, Vault } from "./evidence-crypto";

const DB_NAME = "ai-guard-raw-evidence";
const VAULT = "vault";
const SEGMENTS = "segments";

export type StoredSegment = SealedSegment & {
  id: string;
  incidentId: string;
  startedAt: number;
  endedAt: number;
  mimeType: string;
};

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(VAULT);
      request.result.createObjectStore(SEGMENTS, { keyPath: "id" }).createIndex("incidentId", "incidentId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = body(tx.objectStore(store));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export const loadVault = () => run<Vault | undefined>(VAULT, "readonly", (s) => s.get("vault")) as Promise<Vault | undefined>;
export const saveVault = (vault: Vault) => run(VAULT, "readwrite", (s) => { s.put(vault, "vault"); });
export const putSegment = (segment: StoredSegment) => run(SEGMENTS, "readwrite", (s) => { s.put(segment); });

export async function incidentSegments(incidentId: string): Promise<StoredSegment[]> {
  const found = (await run<StoredSegment[]>(SEGMENTS, "readonly", (s) => s.index("incidentId").getAll(incidentId))) ?? [];
  return found.filter((s) => !isRawExpired(s.startedAt, Date.now())).sort((a, b) => a.startedAt - b.startedAt);
}

export const deleteIncident = (incidentId: string) => run(SEGMENTS, "readwrite", (s) => {
  const cursor = s.index("incidentId").openCursor(incidentId);
  cursor.onsuccess = () => { if (cursor.result) { cursor.result.delete(); cursor.result.continue(); } };
});

/** Deletes every segment recorded 24 hours ago or earlier. */
export const purgeExpired = (now = Date.now()) => run(SEGMENTS, "readwrite", (s) => {
  const cursor = s.openCursor();
  cursor.onsuccess = () => {
    const c = cursor.result;
    if (!c) return;
    if (isRawExpired((c.value as StoredSegment).startedAt, now)) c.delete();
    c.continue();
  };
});

/** Deletes all raw evidence and the vault keys. Footage already stored becomes unreadable. */
export async function forgetVault() {
  await run(SEGMENTS, "readwrite", (s) => { s.clear(); });
  await run(VAULT, "readwrite", (s) => { s.clear(); });
}
