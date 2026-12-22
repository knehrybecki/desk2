/**
 * app.json plus the build number: a store refuses a number that it has already seen, even for the same version.
 * scripts/release-mobile.sh sets DESK_BUILD_NUMBER; without it nothing changes.
 * @param {{ config: any }} context
 * @param {Record<string, string | undefined>} env
 */
module.exports = ({ config }, env = process.env) => {
  const number = env.DESK_BUILD_NUMBER;
  if (!number) return config;
  if (!/^[1-9]\d{0,8}$/.test(number)) throw new Error(`DESK_BUILD_NUMBER must be a whole number, not "${number}".`);
  return {
    ...config,
    android: { ...config.android, versionCode: Number(number) },
    ios: { ...config.ios, buildNumber: number },
  };
};
