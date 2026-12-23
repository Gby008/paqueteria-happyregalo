# PAKAY Administración
Prototype. Use a separate Firebase test project, not the live Happy Regalo project.
Enable Email/Password authentication and Firestore, register a web app, copy firebase-config.example.js to firebase-config.js and insert its public web configuration.
Create an administrator in Authentication and an admins/{uid} document using the Firebase console. Deploy the commercial rules only to the test project.
Serve admin/ over HTTPS. Create customer Authentication accounts manually, then assign their UID in the panel. Never include service account keys.
Before production: test cross-tenant denial, suspension, expiry, account reassignment, migration and admin authorization; implement secure server-side account creation and audit logging. Dates currently use UTC. No payment integration.
