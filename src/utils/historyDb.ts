import type { InspectionResult } from '../types/metadata';

const DB_NAME = 'metascope-history';
const DB_VERSION = 1;
const STORE_NAME = 'inspections';
const MAX_ITEMS = 20;

export interface HistoryRecord {
  id: string;
  savedAt: string;
  report: InspectionResult;
}

function openHistoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveInspectionToHistory(report: InspectionResult): Promise<void> {
  try {
    const db = await openHistoryDb();
    const record: HistoryRecord = {
      id: report.id,
      savedAt: new Date().toISOString(),
      // Store compact copy without large duplicate preview blobs
      report: {
        ...report,
        assets: {
          ...report.assets,
          previewDataUrl: null,
          embeddedThumbDataUrl: null,
        },
      },
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // Enforce retention cap
    const all = await listInspectionHistory();
    if (all.length > MAX_ITEMS) {
      const toRemove = all.slice(MAX_ITEMS);
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (const item of toRemove) store.delete(item.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
    db.close();
  } catch {
    // Ignore IndexedDB quota/privacy-mode errors gracefully
  }
}

export async function listInspectionHistory(): Promise<HistoryRecord[]> {
  try {
    const db = await openHistoryDb();
    const rows = await new Promise<HistoryRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as HistoryRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch {
    return [];
  }
}

export async function clearInspectionHistory(): Promise<void> {
  try {
    const db = await openHistoryDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // Ignore
  }
}
