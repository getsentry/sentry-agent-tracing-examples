import { instrument } from '@flue/runtime';
import * as Sentry from '@sentry/node';

Sentry.init({
	dsn: process.env.SENTRY_DSN,
	tracesSampleRate: 1.0,
});

// `flue run` ends with process.exit(), so buffered spans are sent only if
// something flushes first. Flue disposes instrumentations when the run ends,
// in reverse order of registration: this one goes first so it is disposed
// after Sentry's, which ends any spans still open.
// sentry-manual: flush-before-exit
instrument({
	key: Symbol.for('pr-reviewer.sentry-flush'),
	observe: () => {},
	interceptor: (_operation, _ctx, next) => next(),
	async dispose() {
		await Sentry.flush(5000);
	},
});
// sentry-manual-end

instrument(Sentry.createFlueInstrumentation());
