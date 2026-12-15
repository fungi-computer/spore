import { serve } from "bun";
import { UnsecuredJWT } from "jose";
import { capturePrivateLocalConfigRoot } from "@fungi.computer/truffle";
import { createPrivateLocalServiceManager } from "@fungi.computer/truffle/service";
import { signInFungiAccountWithDeviceCode } from "@fungi.computer/truffle";
import { runFungiCli, fungiCliFailureLine } from "../../src/cli.js";

// Only the remote Hub is a loopback fixture. The device client, credential
// store, Local service, CLI prompts, renderer and PTY all use their real owners.
const refuse = process.argv[2] === "refusal";
const entry = process.argv[3];
const hub = serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (request.method === "HEAD") return new Response(null);
    if (url.pathname === "/api/auth/device/code") {
      if (refuse) return new Response("Method not allowed", { status: 405 });
      return Response.json({
        device_code: "fixture-only-device",
        user_code: "TESTONLY",
        verification_uri: `${url.origin}/device`,
        verification_uri_complete: `${url.origin}/device?user_code=TESTONLY`,
        expires_in: 600,
        interval: 1,
      });
    }
    if (url.pathname === "/api/auth/oauth2/token")
      return Response.json({
        access_token: new UnsecuredJWT({
          sub: "fixture-user",
          "https://fungi.computer/oauth/login": "fixture-login",
        }).encode(),
        refresh_token: "fixture-only-refresh",
        token_type: "Bearer",
        expires_in: 3600,
      });
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return Response.json({
        issuer: url.origin,
        authorization_endpoint: `${url.origin}/authorize`,
        token_endpoint: `${url.origin}/api/auth/oauth2/token`,
        revocation_endpoint: `${url.origin}/revoke`,
        response_types_supported: ["code"],
      });
    if (url.pathname === "/api/v1/teams")
      return Response.json({
        kind: "accepted",
        items: [
          {
            teamId: "fixture-team",
            name: "Fixture Garden",
            handle: "fixture-garden",
          },
        ],
        nextCursor: null,
      });
    return new Response("Fixture route unavailable", { status: 404 });
  },
});
const configRoot = capturePrivateLocalConfigRoot();
const manager = createPrivateLocalServiceManager();
try {
  await runFungiCli(
    entry === "login" ? ["login"] : entry === "acp" ? ["acp", "login"] : [],
    { stdin: process.stdin },
    {
      createServiceManager: () => manager,
      browserAvailable: () => false,
      signInFungiDevice: (_endpoint, options) =>
        signInFungiAccountWithDeviceCode(hub.url.origin, {
          ...options,
          configRoot,
        }),
    },
  );
} catch (cause) {
  process.stderr.write(fungiCliFailureLine(cause));
  process.exitCode = 1;
} finally {
  await manager.stop();
  await hub.stop(true);
}
