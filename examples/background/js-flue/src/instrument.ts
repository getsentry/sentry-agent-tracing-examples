import { instrument } from '@flue/runtime';
import * as Sentry from '@sentry/node';

Sentry.init({
	dsn: process.env.SENTRY_DSN,
	tracesSampleRate: 1.0,
});

instrument(Sentry.createFlueInstrumentation());
