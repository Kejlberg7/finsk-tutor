export function GET() {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  const revision = sha && /^[a-f0-9]{40}$/.test(sha) ? sha : null;
  return Response.json({ revision, environment: process.env.VERCEL_ENV ?? null },
    { headers: { "Cache-Control": "no-store" } });
}
