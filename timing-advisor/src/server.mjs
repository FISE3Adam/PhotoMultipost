import { createAdvice } from './advice.mjs';
import { createApp } from './app.mjs';
import { openBenchmarks } from './benchmark.mjs';
import { config } from './config.mjs';
import { openPostiz } from './postiz.mjs';
import { openStore } from './store.mjs';
import { createSync } from './sync.mjs';

const store = openStore(config.dataDir);
const postiz = openPostiz(config);
const sync = createSync({ store, postiz, config });
const benchmarks = openBenchmarks(config.benchmarkDir);
const app = createApp({ advice: createAdvice({ store, sync, benchmarks, config }), sync });

app.listen(config.port, () =>
  console.log(
    `timing-advisor prêt (port ${config.port}, ${config.defaultTz}, synchro toutes les ${
      config.syncIntervalMs / 60_000
    } min)`
  )
);

const tick = () => sync.due() && sync.start();
tick();
const timer = setInterval(tick, 60_000);

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    clearInterval(timer);
    app.close();
    app.closeAllConnections();
    store.close();
    postiz.close().finally(() => process.exit(0));
  });
}
