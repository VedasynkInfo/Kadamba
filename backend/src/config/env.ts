import dotenv from 'dotenv';

dotenv.config();

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';
const isTest = nodeEnv === 'test';

/** Collected configuration problems, thrown together so misconfig is obvious. */
const problems: string[] = [];

function required(key: string, devFallback?: string): string {
  const value = process.env[key];
  if (value && value.trim()) return value.trim();
  if (!isProduction && devFallback !== undefined) return devFallback;
  problems.push(`Missing required environment variable: ${key}`);
  return '';
}

function optional(key: string, fallback = ''): string {
  const value = process.env[key];
  return value && value.trim() ? value.trim() : fallback;
}

const DEV_JWT_FALLBACK = 'dev_only_change_me_kadamba_secret_key_min_32c';

const mongodbUri = required('MONGODB_URI', 'mongodb://localhost:27017/kadamba');
const jwtSecret = required('JWT_SECRET', DEV_JWT_FALLBACK);
const frontendUrlRaw = required('FRONTEND_URL', 'http://localhost:5173');

// Production-only safety checks.
if (isProduction) {
  if (jwtSecret && jwtSecret.length < 32) {
    problems.push('JWT_SECRET must be at least 32 characters in production');
  }
  if (jwtSecret === DEV_JWT_FALLBACK) {
    problems.push('JWT_SECRET is still the development fallback — set a strong secret');
  }
  const allowLocalMongo = optional('ALLOW_LOCAL_MONGODB', 'false') === 'true';
  if (!allowLocalMongo && (mongodbUri.includes('localhost') || mongodbUri.includes('127.0.0.1'))) {
    problems.push(
      'MONGODB_URI must point at a managed database (not localhost) in production (set ALLOW_LOCAL_MONGODB=true for self-hosted VM MongoDB)'
    );
  }
  if (frontendUrlRaw && !frontendUrlRaw.startsWith('https://')) {
    problems.push('FRONTEND_URL must be an https origin in production');
  }
}

if (problems.length && !isTest) {
  const detail = problems.map((p) => `  - ${p}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${detail}`);
}

/** Comma-separated list of allowed browser origins for CORS. */
const allowedOrigins = frontendUrlRaw
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

/**
 * Cookie policy.
 *
 * The SPA and API normally live on different sites in production
 * (Vercel frontend ↔ Render API), so the refresh cookie must be
 * `SameSite=None; Secure`. In local development both run on `localhost`
 * (different ports are still the same site), where `Lax` works and `Secure`
 * would be rejected over plain HTTP.
 */
const cookieSameSite = (optional('COOKIE_SAMESITE', isProduction ? 'none' : 'lax').toLowerCase() as
  | 'lax'
  | 'strict'
  | 'none');
const cookieSecure = optional('COOKIE_SECURE', String(isProduction)) === 'true';

export const env = {
  nodeEnv,
  isProduction,
  isTest,
  port: Number(process.env.PORT || 4000),
  /** Primary origin (first entry) — used where a single value is needed. */
  frontendUrl: allowedOrigins[0] || 'http://localhost:5173',
  allowedOrigins,
  mongodbUri,
  jwtSecret,
  /** Access-token lifetime. Short by design — the refresh cookie renews it. */
  jwtExpiresIn: optional('JWT_EXPIRES_IN', '15m'),
  /** Refresh-token lifetime (rotating, single-use). */
  refreshExpiresIn: optional('REFRESH_EXPIRES_IN', '30d'),
  jwtIssuer: optional('JWT_ISSUER', 'kadamba-api'),
  jwtAudience: optional('JWT_AUDIENCE', 'kadamba-web'),
  cookie: {
    sameSite: cookieSameSite,
    secure: cookieSecure,
    /** Optional parent domain, e.g. `.kadamba.com`. Empty = host-only. */
    domain: optional('COOKIE_DOMAIN'),
    /** Access token cookie is optional — the SPA keeps it in memory. */
    accessName: optional('ACCESS_COOKIE_NAME', 'kadamba_at'),
    refreshName: optional('REFRESH_COOKIE_NAME', 'kadamba_rt'),
  },
  /** Brute-force lockout policy. */
  security: {
    maxFailedLogins: Number(process.env.MAX_FAILED_LOGINS || 5),
    lockoutMinutes: Number(process.env.LOCKOUT_MINUTES || 15),
    /** Require TOTP enrolment for admin accounts. */
    requireAdminMfa: optional('REQUIRE_ADMIN_MFA', 'false') === 'true',
  },
  /** Trust N proxy hops (Render/Vercel sit behind a load balancer). */
  trustProxy: Number(process.env.TRUST_PROXY || (isProduction ? 1 : 0)),
  logLevel: optional('LOG_LEVEL', isTest ? 'silent' : isProduction ? 'info' : 'debug'),
  /**
   * Upload backend:
   *  - `local`: disk / Render Persistent Disk (`uploadsDir`)
   *  - `azure`: Azure Blob Storage (`AZURE_STORAGE_CONNECTION_STRING` or account + key)
   *
   * When `UPLOAD_STORAGE` is unset and Azure credentials are provided outside
   * tests, Azure Blob Storage is selected automatically.
   */
  uploadStorage: (() => {
    const raw = optional('UPLOAD_STORAGE').toLowerCase();
    if (raw) return raw;
    const hasAzureCreds = Boolean(
      optional('AZURE_STORAGE_CONNECTION_STRING') ||
        (optional('AZURE_STORAGE_ACCOUNT') && optional('AZURE_STORAGE_KEY')),
    );
    return hasAzureCreds && !isTest ? 'azure' : 'local';
  })(),
  /** Azure Blob Storage configuration (active when UPLOAD_STORAGE=azure). */
  azureStorage: {
    connectionString: optional('AZURE_STORAGE_CONNECTION_STRING'),
    account: optional('AZURE_STORAGE_ACCOUNT'),
    key: optional('AZURE_STORAGE_KEY'),
    container: optional('AZURE_STORAGE_CONTAINER', 'kadamba-media'),
    /** Optional CDN / custom HTTPS origin for Azure Blob URLs (without trailing slash). */
    publicUrl: optional('AZURE_STORAGE_PUBLIC_URL').replace(/\/$/, ''),
  },
  /**
   * Absolute path to the canonical uploads directory.
   *
   * Defaults to `<cwd>/uploads`, which is where every existing file and every
   * stored URL already points — so the default is fully backward compatible.
   * On Render, point this at the Persistent Disk mount (e.g.
   * `/var/data/uploads`) so uploads survive deploys. Originals are never
   * relocated automatically; use `npm run uploads:migrate` for that.
   */
  uploadDir: optional('UPLOAD_DIR'),
  /** Image variant generation (sharp). */
  image: {
    /** Master switch — disable to store originals only. */
    optimize: optional('IMAGE_OPTIMIZE', 'true') === 'true',
    /** Widths generated for every raster upload. */
    widths: (optional('IMAGE_WIDTHS', '400,800,1200,1600,2400'))
      .split(',')
      .map((w) => Number(w.trim()))
      .filter((w) => Number.isFinite(w) && w > 0)
      .sort((a, b) => a - b),
    /**
     * AVIF encode ceiling. AVIF is markedly slower than WebP/JPEG, so it is
     * generated only for widths at or below this value.
     */
    avifMaxWidth: Number(process.env.IMAGE_AVIF_MAX_WIDTH || 1600),
    /** Reject absurd source dimensions (decompression-bomb guard). */
    maxPixels: Number(process.env.IMAGE_MAX_PIXELS || 80_000_000),
    webpQuality: Number(process.env.IMAGE_WEBP_QUALITY || 82),
    avifQuality: Number(process.env.IMAGE_AVIF_QUALITY || 62),
    jpegQuality: Number(process.env.IMAGE_JPEG_QUALITY || 84),
  },
  /** Optional public API origin for absolute local upload URLs (e.g. https://api.example.com). */
  publicApiUrl: optional('PUBLIC_API_URL', optional('RENDER_EXTERNAL_URL')),
  email: {
    host: optional('EMAIL_HOST', 'smtp.gmail.com'),
    port: Number(process.env.EMAIL_PORT || 587),
    user: optional('EMAIL_USER'),
    pass: optional('EMAIL_PASS'),
    from: optional('EMAIL_FROM', process.env.EMAIL_USER || ''),
    /** Inbox for contact-form notifications (falls back to EMAIL_USER). */
    to: optional('EMAIL_TO', process.env.EMAIL_USER || ''),
  },
  /**
   * Durable outbox drain policy. Rows are retried with exponential backoff and
   * a lease, so a process killed mid-send is recovered on the next boot.
   */
  emailOutbox: {
    enabled: optional('EMAIL_OUTBOX_ENABLED', 'true') === 'true',
    batchSize: Number(process.env.EMAIL_OUTBOX_BATCH_SIZE || 20),
    maxAttempts: Number(process.env.EMAIL_OUTBOX_MAX_ATTEMPTS || 5),
    /** First retry delay; doubles per attempt up to `maxBackoffMs`. */
    baseBackoffMs: Number(process.env.EMAIL_OUTBOX_BASE_BACKOFF_MS || 60_000),
    maxBackoffMs: Number(process.env.EMAIL_OUTBOX_MAX_BACKOFF_MS || 60 * 60_000),
    /** How long a drainer owns a row before another worker may reclaim it. */
    leaseMs: Number(process.env.EMAIL_OUTBOX_LEASE_MS || 5 * 60_000),
    /** Terminal rows are retained for this many days, then Mongo TTL removes them. */
    retentionDays: Number(process.env.EMAIL_OUTBOX_RETENTION_DAYS || 30),
  },
  /** In-process scheduler. Tests never start it; `CRON_ENABLED=false` disables it. */
  cron: {
    enabled: optional('CRON_ENABLED', 'true') === 'true',
    /** How often the scheduler wakes to check for due jobs. */
    tickMs: Number(process.env.CRON_TICK_MS || 30_000),
    emailDrainIntervalMs: Number(process.env.CRON_EMAIL_INTERVAL_MS || 30_000),
    followUpIntervalMs: Number(process.env.CRON_FOLLOWUP_INTERVAL_MS || 15 * 60_000),
    reminderIntervalMs: Number(process.env.CRON_REMINDER_INTERVAL_MS || 60 * 60_000),
    /** Local server time for the daily jobs. */
    cleanupHour: Number(process.env.CRON_CLEANUP_HOUR || 3),
    cleanupMinute: Number(process.env.CRON_CLEANUP_MINUTE || 0),
    backupHour: Number(process.env.CRON_BACKUP_HOUR || 2),
    backupMinute: Number(process.env.CRON_BACKUP_MINUTE || 0),
  },
  backup: {
    /** Defaults to `<cwd>/backups`; point at the Persistent Disk in production. */
    dir: optional('BACKUP_DIR'),
    retentionDays: Number(process.env.BACKUP_RETENTION_DAYS || 14),
  },
};
