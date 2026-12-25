// Les trois services de Postiz lancés directement par node (l'image officielle
// intercale pnpm + dotenv devant chacun). Les journaux vont sur la sortie du
// conteneur, où Docker les fait tourner (max-size), pas dans des fichiers.
const service = (name, script, args = '') => ({
  name,
  cwd: `/app/apps/${name}`,
  script,
  args,
  out_file: '/dev/null',
  error_file: '/dev/null',
  kill_timeout: 8000,
});
const nest = (name) => ({
  ...service(name, `./dist/apps/${name}/src/main.js`),
  node_args: '--experimental-require-module',
});

module.exports = {
  apps: [
    nest('backend'),
    nest('orchestrator'),
    service('frontend', '/app/node_modules/next/dist/bin/next', 'start -p 4200'),
  ],
};
