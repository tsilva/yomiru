import { sentryOptions } from "./sentry-event.mjs";

let monitoring;

// Only fixed failure categories enter the SDK. Never pass a request, provider
// error, transcript or continuation to monitoring.
export async function reportServerError(type, endpoint, env = process.env) {
  if (env.VERCEL_ENV !== "production" || !env.SENTRY_DSN) return;
  try {
    monitoring ??= import("../server-build/sentry-node.mjs").then(sentry => {
      sentry.initWithoutDefaultIntegrations({
        ...sentryOptions,
        dsn: env.SENTRY_DSN,
        release: sentry.release ?? env.VERCEL_GIT_COMMIT_SHA,
      });
      return sentry;
    });
    const sentry = await monitoring;
    const failure = new Error();
    failure.name = type;
    const id = sentry.captureException(failure, { tags: { endpoint } });
    if (await sentry.flush(1500)) return id;
  } catch {
    // Telemetry must not change the tutor's response.
  }
}

export function monitorHandler(endpoint, handler, env = process.env) {
  return async (request, response) => {
    try {
      return await handler(request, response);
    } catch (error) {
      await reportServerError("UnhandledServerError", endpoint, env);
      throw error;
    }
  };
}
