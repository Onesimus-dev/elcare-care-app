import { NextResponse } from 'next/server';

/**
 * Health check endpoint for container orchestration and monitoring.
 * Returns a simple JSON response indicating the service is healthy.
 *
 * This endpoint is used by Docker health checks and Kubernetes liveness probes,
 * and by the post-deploy smoke route matrix to validate service identity.
 *
 * The endpoint is intentionally unauthenticated and always returns HTTP 200
 * with JSON containing stable identity fields:
 * - `service`: stable service name (`elcarehub-frontend`)
 * - `version`: deployed application version
 * - `environment`: deployment environment/network where available
 */
export async function GET() {
  const environment =
    process.env.APP_ENV ||
    process.env.NEXT_PUBLIC_APP_ENV ||
    process.env.NODE_ENV ||
    'unknown';

  const network =
    process.env.STELLAR_NETWORK ||
    process.env.NEXT_PUBLIC_STELLAR_NETWORK ||
    process.env.NEXT_PUBLIC_NETWORK ||
    'unknown';

  return NextResponse.json(
    {
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'elcarehub-frontend',
      version: process.env.APP_VERSION || '0.1.0',
      environment,
      network,
    },
    { status: 200 }
  );
}