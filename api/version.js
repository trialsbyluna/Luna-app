/*
 * Which version of Luna is live. The page checks this now and then and
 * shows "Luna has been updated, refresh" when it changes.
 * Vercel fills in these values on every deployment.
 */

export default function handler(req, res) {

  res.setHeader("Cache-Control", "no-store");

  return res.status(200).json({
    version:
      process.env.VERCEL_GIT_COMMIT_SHA ||
      process.env.VERCEL_DEPLOYMENT_ID ||
      "local"
  });

}
