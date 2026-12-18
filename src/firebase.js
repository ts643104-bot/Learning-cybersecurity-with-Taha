import { getApps, initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || ""
};

export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);
export const firebaseApp = firebaseConfigured ? (getApps()[0] || initializeApp(config)) : null;
export const auth = firebaseApp ? getAuth(firebaseApp) : null;
export const db = firebaseApp ? getFirestore(firebaseApp) : null;
export const googleProvider = firebaseApp ? new GoogleAuthProvider() : null;

export const ADMIN_EMAIL = "ts643104@gmail.com";
export const INSTAPAY_URL = "https://ipn.eg/S/tahasultanabdullat/instapay/2Db5GZ";
export const PAYMENT_PHONE = "01140971703";
export const WHATSAPP_URL = "https://wa.me/201140971703";
export const TELEGRAM_URL = "https://t.me/a3Taha";
export const WALLET_METHODS = "InstaPay أو أي محفظة إلكترونية (Vodafone Cash, Etisalat Cash, Orange Cash, WE Pay)";

export const tierIds = ["level_1", "level_2", "level_3", "bundle_2", "bundle_all"];
export const tierNames = {
  level_1: "الأساسيات وأمن الشبكات",
  level_2: "الأمن الهجومي واختبار اختراق الويب",
  level_3: "العمليات الأمنية SOC والاستجابة للحوادث",
  bundle_2: "اختار مستويين",
  bundle_all: "الباقة الكاملة — المستويات الثلاثة"
};
