const { auth } = require("./fixture");

auth.createUser({
  email: "android.qa@example.test",
  password: "ExamplePassword2500",
  emailVerified: true,
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
