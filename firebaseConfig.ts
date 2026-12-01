/// <reference types="vite/client" />
// --- تنظیمات محیطی فایربیس (Zero Hardcoded Secrets) ---
// مقادیر ابتدا از متغیرهای محیطی (VITE_FIREBASE_*) و در غیر این صورت از پیکربندی ثبت‌شده توسط AI Studio (firebase-applet-config.json) خوانده می‌شوند.
// در نبود پیکربندی، اپلیکیشن به‌صورت ایمن در حالت محلی (Local-First) اجرا می‌شود.
import provisionedAppletConfig from './firebase-applet-config.json';
import type { FirebaseConfig } from './types';

const cleanEnv = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const isVitest = Boolean(import.meta.env?.VITEST);
const envProjectId = cleanEnv(import.meta.env?.VITE_FIREBASE_PROJECT_ID);
const envApiKey = cleanEnv(import.meta.env?.VITE_FIREBASE_API_KEY);
const hasExplicitEnvConfig = Boolean(envProjectId && envApiKey);

const appletCfg =
  !hasExplicitEnvConfig && !isVitest && provisionedAppletConfig
    ? (provisionedAppletConfig as Partial<FirebaseConfig>)
    : {};

const projectId = envProjectId || cleanEnv(appletCfg.projectId);
const apiKey = envApiKey || cleanEnv(appletCfg.apiKey);
const firestoreDatabaseId = hasExplicitEnvConfig
  ? cleanEnv(import.meta.env?.VITE_FIREBASE_DATABASE_ID) || undefined
  : cleanEnv(appletCfg.firestoreDatabaseId) || undefined;

export const DEFAULT_FIREBASE_CONFIG: FirebaseConfig & { measurementId?: string } = {
  apiKey,
  authDomain:
    cleanEnv(import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN) ||
    cleanEnv(appletCfg.authDomain) ||
    (projectId ? `${projectId}.firebaseapp.com` : ''),
  projectId,
  storageBucket:
    cleanEnv(import.meta.env?.VITE_FIREBASE_STORAGE_BUCKET) ||
    cleanEnv(appletCfg.storageBucket) ||
    (projectId ? `${projectId}.firebasestorage.app` : ''),
  messagingSenderId:
    cleanEnv(import.meta.env?.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
    cleanEnv(appletCfg.messagingSenderId),
  appId:
    cleanEnv(import.meta.env?.VITE_FIREBASE_APP_ID) ||
    cleanEnv(appletCfg.appId),
  measurementId:
    cleanEnv(import.meta.env?.VITE_FIREBASE_MEASUREMENT_ID) ||
    cleanEnv((appletCfg as Record<string, unknown>).measurementId),
  ...(firestoreDatabaseId ? { firestoreDatabaseId } : {}),
};

export const IS_DEFAULT_FIREBASE_ENABLED = Boolean(
  DEFAULT_FIREBASE_CONFIG.apiKey && DEFAULT_FIREBASE_CONFIG.projectId
);
