import type { PrivateLocalServiceStatus } from "@fungi.computer/truffle";

export const localServiceReady: PrivateLocalServiceStatus = {
  protocol: 5,
  serviceId: "fixture-service",
  pid: process.pid,
  version: "source",
  baseUrl: "http://127.0.0.1:12345",
  diagnostics: { state: "active" },
};
