import { runOnboarding } from "../../src/onboarding.js";

const opened = await runOnboarding({
  interactive: true,
  yes: false,
  subscriptions: [
    { providerId: "openai", name: "ChatGPT", label: "Sign in with ChatGPT" },
  ],
  write: (text) => {
    process.stdout.write(text);
  },
  signIn: () =>
    new Promise<void>((_resolve, reject) => {
      process.once("SIGINT", () => {
        reject(new DOMException("Device sign-in cancelled.", "AbortError"));
      });
      process.stdout.write("DEVICE_WAIT_READY\n");
    }),
});
process.stdout.write(`SETUP_RESULT ${String(opened)}\n`);
