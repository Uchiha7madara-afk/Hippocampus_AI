import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { GOOGLE_WORKSPACE_SCOPES } from './google-scopes.ts';

export const SCOPES = [...GOOGLE_WORKSPACE_SCOPES];

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

export const googleWorkspaceAuthProvider = new GoogleAuthProvider();

for (const scope of SCOPES) {
  googleWorkspaceAuthProvider.addScope(scope);
}
