import { cert, initializeApp } from 'firebase-admin/app';
import { getMessaging, Messaging } from 'firebase-admin/messaging';

export function webConfig() {
  if (!process.env.FCM_WEB_CONFIG || !process.env.FCM_CREDENTIAL_FILE) return;
  const {projectId, appId, apiKey, messagingSenderId} = JSON.parse(process.env.FCM_WEB_CONFIG);
  if (![projectId, appId, apiKey, messagingSenderId].every(v => typeof v === 'string' && v)) {
    throw new Error('Incomplete Firebase Web App configuration');
  }
  return {projectId, appId, apiKey, messagingSenderId};
}

let sender: Messaging | undefined;
export function validToken(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_:-]{50,2048}$/.test(token);
}

export async function sendFirebase(token: string, data: Record<string,string>, validateOnly = false) {
  const config = webConfig();
  if (!config || !validToken(token)) throw new Error('Invalid FCM configuration or registration');
  sender ??= getMessaging(initializeApp({
    projectId: config.projectId, credential: cert(process.env.FCM_CREDENTIAL_FILE!),
  }, 'pos-alerts'));
  // Only the native service or the web service worker renders the data message.
  if (data.scope) {
    return sender.send({token, data, android: {priority: 'high',
      ttl: data.kind === 'test' ? 60000 : 120000, restrictedPackageName: 'com.myownresto.mobile',
    }}, validateOnly);
  }
  return sender.send({token, data, webpush: {headers: {
    TTL: data.kind === 'test' ? '60' : '120', Urgency: 'high',
    Topic: (data.ticketId || data.id).replace(/-/g,'').slice(0,32),
  }}}, validateOnly);
}

export function expiredPush(error: unknown) {
  const e = error as {code?: string; statusCode?: number};
  return e?.statusCode === 404 || e?.statusCode === 410 ||
    e?.code === 'messaging/registration-token-not-registered' ||
    e?.code === 'messaging/invalid-registration-token';
}
