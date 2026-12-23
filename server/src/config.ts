export interface Config {
  databaseUrl: string;
  appSecret: string;
  publicUrl: string;
  port: number;
  uploadDir: string;
  bootstrapAdmin?: { email: string; password: string };
  imapPollSeconds: number;
  /** The phone system for SIP accounts (deploy/phone) and the folder shared with it. No host: only Twilio works. */
  phoneHost?: string;
  phoneDir: string;
  /** Where the phone system finds the CRM, to bring it the sound of calls an AI agent takes. The port must not be open to the internet. */
  phoneAudioHost: string;
  phoneAudioPort: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const v = env[name];
    if (!v) throw new Error(`Missing environment variable ${name}`);
    return v;
  };
  const appSecret = required('APP_SECRET');
  if (appSecret.length < 32) throw new Error('APP_SECRET must be at least 32 characters');
  return {
    databaseUrl: required('DATABASE_URL'),
    appSecret,
    publicUrl: (env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    port: Number(env.PORT ?? 3000),
    uploadDir: env.UPLOAD_DIR ?? 'uploads',
    bootstrapAdmin:
      env.BOOTSTRAP_ADMIN_EMAIL && env.BOOTSTRAP_ADMIN_PASSWORD
        ? { email: env.BOOTSTRAP_ADMIN_EMAIL, password: env.BOOTSTRAP_ADMIN_PASSWORD }
        : undefined,
    imapPollSeconds: Number(env.IMAP_POLL_SECONDS ?? 60),
    phoneHost: env.PHONE_HOST || undefined,
    phoneDir: env.PHONE_DIR ?? '/data/phone',
    phoneAudioHost: env.PHONE_AUDIO_HOST ?? 'app',
    phoneAudioPort: Number(env.PHONE_AUDIO_PORT ?? 9092),
  };
}
