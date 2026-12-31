// Kamakshi Admin — public configuration only (Neon free tier).
// Fill these AFTER creating the Neon project (see README).
// These are public endpoint URLs, not secrets. RLS + single-admin allowlist
// do the protecting. NEVER put the Neon database connection string, database
// password, or any API key/secret in this file or anywhere in this folder.
window.KAMAKSHI_CONFIG = {
  // Managed Better Auth URL, e.g.
  // "https://ep-xxxx.neonauth.ap-southeast-1.aws.neon.tech/neondb/auth"
  NEON_AUTH_URL: "https://ep-young-unit-bsph7p0m.neonauth.c-7.ap-southeast-1.aws.neon.tech/neondb/auth",
  // Data API (PostgREST) URL, e.g.
  // "https://ep-xxxx.apirest.ap-southeast-1.aws.neon.tech/neondb/rest/v1"
  NEON_DATA_API_URL: "https://ep-young-unit-bsph7p0m.apirest.c-7.ap-southeast-1.aws.neon.tech/neondb/rest/v1",
  ADMIN_EMAIL: "manojj@ashvions.com",              // single admin allowlist email (also in DB)
  REQUIRE_EMAIL_OTP_STEPUP: true, // password + emailed code (Neon TOTP MFA is roadmap-only)
  SESSION_IDLE_MINUTES: 30
};
