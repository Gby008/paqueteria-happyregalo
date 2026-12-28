// For live billing set billingMode to "live", fill expectedCommercialProjectId and use that project's web configuration.
export const billingMode = "test";
export const expectedTestProjectId = "your-staging-project";
export const expectedCommercialProjectId = "";
export const firebaseConfig = {
  apiKey: "REPLACE",
  authDomain: "your-staging-project.firebaseapp.com",
  projectId: expectedTestProjectId,
  appId: "REPLACE",
};
