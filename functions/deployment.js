function deploymentMode(project, env) {
  const mode = env.PAKAY_BILLING_MODE ?? "test";
  if (env.FUNCTIONS_EMULATOR === "true") {
    return mode === "test" && project === "demo-pakay" &&
      env.FIRESTORE_EMULATOR_HOST && env.FIREBASE_AUTH_EMULATOR_HOST ? "test" : null;
  }
  if (typeof project !== "string" || !/^[a-z][a-z0-9-]{4,29}$/.test(project) ||
      project === "pakay-e8893" || project.startsWith("demo-")) return null;
  if (mode === "test" && project === env.PAKAY_TEST_PROJECT_ID) return "test";
  if (mode === "live" && project === env.PAKAY_COMMERCIAL_PROJECT_ID &&
      project !== env.PAKAY_TEST_PROJECT_ID) return "live";
  return null;
}

function stripeKeyMatchesMode(key, mode) {
  const match = typeof key === "string" && /^(?:sk|rk|rkcs)_(test|live)_/.exec(key);
  return !!match && match[1] === mode;
}

function billingFunctionNames(mode) {
  const tag = mode === "live" ? "Live" : "Test";
  return {
    status: `get${tag}Billing`,
    checkout: `create${tag}Checkout`,
    reconcile: `reconcile${tag}Checkout`,
    cancel: `cancel${tag}Checkout`,
    portal: `create${tag}BillingPortal`,
    webhook: `stripe${tag}Webhook`,
  };
}

module.exports = { deploymentMode, stripeKeyMatchesMode, billingFunctionNames };
