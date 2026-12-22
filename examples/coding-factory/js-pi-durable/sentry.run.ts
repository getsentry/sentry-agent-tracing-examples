import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { Layer } from "effect";

import config, { hosting, monitors } from "./factory.config.ts";
import { r2State } from "./infra/r2-state.ts";
import { setupStack } from "./infra/sentry-setup.ts";

export default setupStack(
  config.sentryOrg,
  monitors,
  r2State({ bucket: hosting.stateBucket }).pipe(
    Layer.provide(passphraseEncryption().pipe(Layer.orDie))
  )
);
