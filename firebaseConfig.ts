/// <reference types="vite/client" />
// --- تنظیمات محیطی فایربیس (Zero Hardcoded Secrets) ---
// مقادیر صرفاً از متغیرهای محیطی (VITE_FIREBASE_*) خوانده می‌شوند.
// در نبود متغیرهای محیطی، اپلیکیشن به‌صورت ایمن در حالت محلی (Local-First) اجرا می‌شود.

const cleanEnv = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const projectId = cleanEnv(import.meta.env?.VITE_FIREBASE_PROJECT_ID);
const apiKey = cleanEnv(import.meta.env?.VITE_FIREBASE_API_KEY);

export const DEFAULT_FIREBASE_CONFIG = {
  apiKey,
  authDomain:
    cleanEnv(import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN) ||
    (projectId ? `${projectId}.firebaseapp.com` : ''),
  projectId,
  storageBucket:
    cleanEnv(import.meta.env?.VITE_FIREBASE_STORAGE_BUCKET) ||
    (projectId ? `${projectId}.firebasestorage.app` : ''),
  messagingSenderId: cleanEnv(import.meta.env?.VITE_FIREBASE_MESSAGING_SENDER_ID),
  appId: cleanEnv(import.meta.env?.VITE_FIREBASE_APP_ID),
  measurementId: cleanEnv(import.meta.env?.VITE_FIREBASE_MEASUREMENT_ID),
};

export const IS_DEFAULT_FIREBASE_ENABLED = Boolean(
  DEFAULT_FIREBASE_CONFIG.apiKey && DEFAULT_FIREBASE_CONFIG.projectId
);
