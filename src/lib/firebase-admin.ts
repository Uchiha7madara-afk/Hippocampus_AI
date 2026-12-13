import fs from 'fs';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function loadDefaultFirebaseProjectId(): string | undefined {
  try {
    const configUrl = new URL('../../firebase-applet-config.json', import.meta.url);
    const raw = fs.readFileSync(configUrl, 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    return typeof parsed.projectId === 'string' && parsed.projectId.trim()
      ? parsed.projectId.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

function initFirebaseAdminApp() {
  if (getApps().length > 0) {
    return getApps()[0];
  }

  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() || loadDefaultFirebaseProjectId();
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();

  if (serviceAccountJson) {
    const parsed = JSON.parse(serviceAccountJson);
    return initializeApp({
      credential: cert(parsed),
      projectId: parsed.project_id || projectId,
    });
  }

  return initializeApp({
    projectId,
  });
}

initFirebaseAdminApp();

export const adminAuth = getAuth();
