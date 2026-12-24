// #4631: exits 0 when a google-services.json lists the app id of an app profile, 1
// when it does not. `mobile-build.yml` asks before handing the file to Gradle, whose
// google-services plugin fails the build for an app the file does not name.
//
//   node google-services-has-app.cjs <google-services.json> <profile.json>
const { readFileSync } = require('node:fs');

const [configPath, profilePath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const { appId } = JSON.parse(readFileSync(profilePath, 'utf8'));
const listed = (config.client || []).some(
  (client) => client?.client_info?.android_client_info?.package_name === appId,
);
process.exit(listed ? 0 : 1);
