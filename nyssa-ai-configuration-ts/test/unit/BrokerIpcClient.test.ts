// Responsibility: Unit test host-local broker IPC transport (mode: "config" NDJSON over Windows Named Pipe / Unix Domain Socket), error mapping, and fail-closed isolation.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as net from "node:net";
import * as crypto from "node:crypto";
import { fail, type Result } from "@nyssa-ai/result";
import { ConfigurationClient } from "../../src/ConfigurationClient.js";
import { ProtectedFileSystem } from "../../src/fileSecurity/ProtectedFileSystem.js";
import type { IKeyring } from "../../src/keyring/IKeyring.js";
import { ConfigurationManifestReader } from "../../src/manifest/ConfigurationManifestReader.js";
import { ConfigurationRecoveryHandle } from "../../src/recovery/ConfigurationRecoveryHandle.js";

interface BrokerMailEndpoint {
  readonly Host: string;
  readonly Port: number;
}

interface BrokerMailPatch {
  readonly Port: number;
}

class FailingKeyring implements IKeyring {
  public async get(): Promise<Result<Buffer | null>> {
    return fail("broker mode must not touch keyring", "Unavailable");
  }

  public async set(): Promise<Result<void>> {
    return fail("broker mode must not touch keyring", "Unavailable");
  }

  public async delete(): Promise<Result<void>> {
    return fail("broker mode must not touch keyring", "Unavailable");
  }
}

class MockBrokerServer {
  public readonly endpoint: string;
  private readonly _server: net.Server;
  private readonly _sockets = new Set<net.Socket>();
  private readonly _isUnixSocket: boolean;

  private constructor(endpoint: string, server: net.Server, sockets: Set<net.Socket>, isUnixSocket: boolean) {
    this.endpoint = endpoint;
    this._server = server;
    this._sockets = sockets;
    this._isUnixSocket = isUnixSocket;
  }

  public static async start(handler: (request: Record<string, unknown>) => string): Promise<MockBrokerServer> {
    const id = crypto.randomUUID().replace(/-/g, "");
    const isWin = process.platform === "win32";
    const endpoint = isWin
      ? `\\\\.\\pipe\\nyssa-cfg-ts-test-${id}`
      : path.join(os.tmpdir(), `nc-${id.slice(0, 12)}.sock`);

    if (!isWin && fs.existsSync(endpoint)) {
      fs.unlinkSync(endpoint);
    }

    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));

      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
          buffer = buffer.slice(newlineIdx + 1);
          if (line.length === 0) continue;

          const parsed = JSON.parse(line) as Record<string, unknown>;
          const responseJson = handler(parsed);
          socket.write(`${responseJson}\n`, "utf8");
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, () => {
        server.off("error", reject);
        resolve();
      });
    });

    return new MockBrokerServer(endpoint, server, sockets, !isWin);
  }

  public async close(): Promise<void> {
    for (const socket of this._sockets) {
      socket.destroy();
    }
    this._sockets.clear();
    await new Promise<void>((resolve) => {
      this._server.close(() => resolve());
    });
    if (this._isUnixSocket && fs.existsSync(this.endpoint)) {
      try {
        fs.unlinkSync(this.endpoint);
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

function writeBrokerManifest(manifestPath: string, applicationName: string, endpoint: string): void {
  const dir = path.dirname(manifestPath);
  expect(ProtectedFileSystem.createDirectory(dir).ok).toBe(true);
  const json = JSON.stringify(
    {
      version: 1,
      broker: {
        isEnabled: true,
        endpoint
      },
      applications: {
        [applicationName]: {
          useBroker: true
        }
      }
    },
    null,
    2
  );
  expect(ProtectedFileSystem.createFile(manifestPath, json).ok).toBe(true);
}

function unwrapJsonValue(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    return JSON.parse(raw) as Record<string, unknown>;
  }
  return raw as Record<string, unknown>;
}

describe("BrokerIpcClient", () => {
  let homeDir: string;

  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-broker-ipc-"));
    ProtectedFileSystem.createDirectory(homeDir);
  });

  afterEach(() => {
    try {
      fs.rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("brokerIpcClient_executesAllConfigOperationsOverLocalPipeOrSocket", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const server = await MockBrokerServer.start((request) => {
      requests.push(request);
      expect(request["mode"]).toBe("config");
      expect(request["application"]).toBe("broker-app");

      const op = request["operation"];
      if (op === "list") return '{"ok":true,"keys":["apiKey","host"]}';
      if (op === "listMetadata") {
        return '{"ok":true,"metadata":[{"key":"apiKey","provider":"aesLocal","isSecret":true,"reauthRequired":false},{"key":"host","provider":"plaintext","isSecret":false,"reauthRequired":false}]}';
      }
      if (op === "get" && request["key"] === "host") return '{"ok":true,"value":"smtp.broker.test"}';
      if (op === "get" && request["key"] === "endpoint") {
        return '{"ok":true,"value":"{\\"Host\\":\\"smtp.keyed.test\\",\\"Port\\":465}","json":true}';
      }
      if (op === "getNamespace") {
        return '{"ok":true,"value":"{\\"Host\\":\\"smtp.ns.test\\",\\"Port\\":587}"}';
      }
      if (op === "set") return '{"ok":true}';
      if (op === "setNamespace") return '{"ok":true}';
      if (op === "mergeNamespace") return '{"ok":true}';
      if (op === "remove" && request["key"] === "apiKey") {
        return '{"ok":true,"removal":{"remoteValueRemains":true}}';
      }
      if (op === "remove") return '{"ok":true,"removal":{"remoteValueRemains":false}}';
      if (op === "move" && typeof request["provider"] === "string") {
        return '{"ok":true,"move":{"sourceWithdrawn":false}}';
      }
      if (op === "move") return '{"ok":true,"move":{"sourceWithdrawn":true}}';
      if (op === "recover") return '{"ok":true,"recovery":{"status":"completed"}}';
      return '{"ok":false,"error":{"category":"Validation","userMessage":"Unsupported.","technicalMessage":"unexpected operation"}}';
    });

    try {
      const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
      writeBrokerManifest(manifestPath, "broker-app", server.endpoint);

      const unusedLocalDir = path.join(homeDir, "never-created-local-dir");
      const initRes = await ConfigurationClient.initialize({
        applicationName: "broker-app",
        configDirectory: unusedLocalDir,
        configManifest: manifestPath,
        keyring: new FailingKeyring()
      });
      expect(initRes.ok).toBe(true);
      if (!initRes.ok) return;
      const config = initRes.value;

      // 1. list
      const keys = (await config.list("mail")).throwIfError();
      expect(keys).toEqual(["apiKey", "host"]);

      // 2. listEntryMetadata
      const metadata = (await config.listEntryMetadata("mail")).throwIfError();
      expect(metadata).toEqual([
        { key: "apiKey", provider: "aesLocal", isSecret: true, reauthRequired: false },
        { key: "host", provider: "plaintext", isSecret: false, reauthRequired: false }
      ]);

      // 3. get
      expect((await config.get("mail", "host")).throwIfError()).toBe("smtp.broker.test");

      // 4. getNamespace
      const nsDto = (await config.getNamespace<BrokerMailEndpoint>("mail")).throwIfError();
      expect(nsDto.Host).toBe("smtp.ns.test");
      expect(nsDto.Port).toBe(587);

      // 5. getAs (keyed)
      const keyedDto = (await config.getAs<BrokerMailEndpoint>("mail", "endpoint")).throwIfError();
      expect(keyedDto.Host).toBe("smtp.keyed.test");
      expect(keyedDto.Port).toBe(465);

      // 6. set
      expect((await config.set("mail", "password", "broker-secret", { provider: "aesLocal" })).ok).toBe(true);

      // 7. setNamespace
      expect((await config.setNamespace<BrokerMailEndpoint>("mail", { Host: "smtp.replace.test", Port: 2525 })).ok).toBe(true);

      // 8. setAs (keyed)
      expect(
        (
          await config.setAs<BrokerMailEndpoint>(
            "mail",
            "endpoint",
            { Host: "smtp.keyed-write.test", Port: 8465 },
            { provider: "aesLocal" }
          )
        ).ok
      ).toBe(true);

      // 9. mergeSettings
      expect((await config.mergeSettings<BrokerMailPatch>("mail", { Port: 9587 })).ok).toBe(true);

      // 10. remove (remoteValueRemains true and false)
      const removal = (await config.remove("mail", "apiKey")).throwIfError();
      expect(removal.remoteValueRemains).toBe(true);
      const localRemoval = (await config.remove("mail", "host")).throwIfError();
      expect(localRemoval.remoteValueRemains).toBe(false);

      // 11. move (wire sourceWithdrawn false -> sourceValueRemains true; wire sourceWithdrawn true -> sourceValueRemains false)
      const move = (await config.move("mail", "apiKey", "aesLocal")).throwIfError();
      expect(move.sourceValueRemains).toBe(true);
      const moveToPlain = (await config.move("mail", "apiKey", "Default")).throwIfError();
      expect(moveToPlain.sourceValueRemains).toBe(false);

      // 12. recover
      const handle = ConfigurationRecoveryHandle.import("broker-recovery-handle-xyz").throwIfError();
      const recovery = (await config.recover(handle)).throwIfError();
      expect(recovery.status).toBe("Completed");

      // Verify exact wire requests recorded by mock server.
      expect(requests).toHaveLength(14);

      const setRequest = requests[5]!;
      expect(setRequest["operation"]).toBe("set");
      expect(setRequest["namespace"]).toBe("mail");
      expect(setRequest["key"]).toBe("password");
      expect(setRequest["value"]).toBe("broker-secret");
      expect(setRequest["provider"]).toBe("aesLocal");
      expect(setRequest["json"] ?? false).toBe(false);

      const setNsRequest = requests[6]!;
      expect(setNsRequest["operation"]).toBe("setNamespace");
      expect(setNsRequest["namespace"]).toBe("mail");
      const setNsPayload = unwrapJsonValue(setNsRequest["value"]);
      expect(setNsPayload["Host"]).toBe("smtp.replace.test");
      expect(setNsPayload["Port"]).toBe(2525);

      const setKeyedRequest = requests[7]!;
      expect(setKeyedRequest["operation"]).toBe("set");
      expect(setKeyedRequest["namespace"]).toBe("mail");
      expect(setKeyedRequest["key"]).toBe("endpoint");
      expect(setKeyedRequest["provider"]).toBe("aesLocal");
      expect(setKeyedRequest["json"]).toBe(true);
      const setKeyedPayload = unwrapJsonValue(setKeyedRequest["value"]);
      expect(setKeyedPayload["Host"]).toBe("smtp.keyed-write.test");
      expect(setKeyedPayload["Port"]).toBe(8465);

      const mergeRequest = requests[8]!;
      expect(mergeRequest["operation"]).toBe("mergeNamespace");
      expect(mergeRequest["namespace"]).toBe("mail");
      const mergePayload = unwrapJsonValue(mergeRequest["value"]);
      expect(mergePayload["Port"]).toBe(9587);

      const removeRequest = requests[9]!;
      expect(removeRequest["operation"]).toBe("remove");
      expect(removeRequest["namespace"]).toBe("mail");
      expect(removeRequest["key"]).toBe("apiKey");

      const removePlainRequest = requests[10]!;
      expect(removePlainRequest["operation"]).toBe("remove");
      expect(removePlainRequest["key"]).toBe("host");

      const moveRequest = requests[11]!;
      expect(moveRequest["operation"]).toBe("move");
      expect(moveRequest["namespace"]).toBe("mail");
      expect(moveRequest["key"]).toBe("apiKey");
      expect(moveRequest["provider"]).toBe("aesLocal");

      const movePlainRequest = requests[12]!;
      expect(movePlainRequest["operation"]).toBe("move");
      expect(movePlainRequest["namespace"]).toBe("mail");
      expect(movePlainRequest["key"]).toBe("apiKey");
      expect(movePlainRequest["provider"] == null).toBe(true);

      const recoverRequest = requests[13]!;
      expect(recoverRequest["operation"]).toBe("recover");
      expect(recoverRequest["recoveryHandle"]).toBe("broker-recovery-handle-xyz");

      // Local directory must never be created in broker mode.
      expect(fs.existsSync(unusedLocalDir)).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("brokerIpcClient_whenEndpointUnreachable_failsClosedWithUnavailableWithoutCreatingLocalDirectories", async () => {
    const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
    const unusedLocalDir = path.join(homeDir, "never-created-fallback");
    const uniqueId = crypto.randomUUID().replace(/-/g, "");
    const missingEndpoint =
      process.platform === "win32"
        ? `\\\\.\\pipe\\nyssa-cfg-ts-missing-${uniqueId}`
        : path.join(os.tmpdir(), `nc-miss-${uniqueId.slice(0, 12)}.sock`);

    writeBrokerManifest(manifestPath, "broker-app", missingEndpoint);

    const initRes = await ConfigurationClient.initialize({
      applicationName: "broker-app",
      configDirectory: unusedLocalDir,
      configManifest: manifestPath,
      keyring: new FailingKeyring()
    });
    expect(initRes.ok).toBe(true);
    if (!initRes.ok) return;

    const getRes = await initRes.value.get("mail", "host");
    expect(getRes.ok).toBe(false);
    if (!getRes.ok) {
      expect(getRes.category).toBe("Unavailable");
    }
    expect(fs.existsSync(unusedLocalDir)).toBe(false);
  });

  it("brokerIpcClient_whenBrokerDeniesOrReportsNotFound_mapsErrorCategories", async () => {
    const server = await MockBrokerServer.start((request) => {
      if (request["namespace"] === "restricted") {
        return '{"ok":false,"error":{"category":"Forbidden","userMessage":"Access denied by configuration broker.","technicalMessage":"broker: caller denied for broker-app/restricted"}}';
      }
      return '{"ok":false,"error":{"category":"NotFound","userMessage":"The configuration entry was not found.","technicalMessage":"broker: missing entry"}}';
    });

    try {
      const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
      writeBrokerManifest(manifestPath, "broker-app", server.endpoint);

      const initRes = await ConfigurationClient.initialize({
        applicationName: "broker-app",
        configManifest: manifestPath,
        keyring: new FailingKeyring()
      });
      expect(initRes.ok).toBe(true);
      if (!initRes.ok) return;
      const config = initRes.value;

      const forbidden = await config.get("restricted", "apiKey");
      expect(forbidden.ok).toBe(false);
      if (!forbidden.ok) {
        expect(forbidden.category).toBe("Forbidden");
        expect(forbidden.errors[0]?.userMessage).toBe("Access denied by configuration broker.");
        expect(forbidden.errors[0]?.technicalMessage).toContain("broker-app/restricted");
      }

      const notFound = await config.get("mail", "missing");
      expect(notFound.ok).toBe(false);
      if (!notFound.ok) {
        expect(notFound.category).toBe("NotFound");
      }
    } finally {
      await server.close();
    }
  });

  it("brokerIpcClient_getAsString_withNumericPlainStringReturnsStringWithoutJsonParsing", async () => {
    const server = await MockBrokerServer.start((request) => {
      const op = request["operation"];
      const key = request["key"];
      if (op === "get" && key === "pin") {
        return '{"ok":true,"value":"1234"}';
      }
      if (op === "get" && key === "pinFalseFlag") {
        return '{"ok":true,"value":"1234","json":false}';
      }
      if (op === "get" && key === "portNumber") {
        return '{"ok":true,"value":"1234","json":true}';
      }
      return '{"ok":false,"error":{"category":"NotFound","userMessage":"Missing.","technicalMessage":"missing"}}';
    });

    try {
      const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
      writeBrokerManifest(manifestPath, "broker-app", server.endpoint);

      const initRes = await ConfigurationClient.initialize({
        applicationName: "broker-app",
        configManifest: manifestPath,
        keyring: new FailingKeyring()
      });
      expect(initRes.ok).toBe(true);
      if (!initRes.ok) return;
      const config = initRes.value;

      const pinRes = (await config.getAs<string>("mail", "pin")).throwIfError();
      expect(typeof pinRes).toBe("string");
      expect(pinRes).toBe("1234");
      expect(pinRes).not.toBe(1234);

      const pinFalseRes = (await config.getAs<string>("mail", "pinFalseFlag")).throwIfError();
      expect(typeof pinFalseRes).toBe("string");
      expect(pinFalseRes).toBe("1234");

      const portRes = (await config.getAs<number>("mail", "portNumber")).throwIfError();
      expect(typeof portRes).toBe("number");
      expect(portRes).toBe(1234);
    } finally {
      await server.close();
    }
  });

  it("brokerIpcClient_move_normalizesDefaultAndLiteralCaseInsensitively", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const server = await MockBrokerServer.start((request) => {
      requests.push(request);
      return '{"ok":true,"move":{"sourceWithdrawn":true}}';
    });

    try {
      const manifestPath = ConfigurationManifestReader.defaultManifestPath(homeDir);
      writeBrokerManifest(manifestPath, "broker-app", server.endpoint);

      const initRes = await ConfigurationClient.initialize({
        applicationName: "broker-app",
        configManifest: manifestPath,
        keyring: new FailingKeyring()
      });
      expect(initRes.ok).toBe(true);
      if (!initRes.ok) return;
      const config = initRes.value;

      for (const dest of ["default", "DEFAULT", " Default ", "literal", "Literal", "   "]) {
        const res = await config.move("mail", "apiKey", dest);
        expect(res.ok).toBe(true);
      }
      const trimmedRes = await config.move("mail", "apiKey", "  aesLocal  ");
      expect(trimmedRes.ok).toBe(true);

      expect(requests).toHaveLength(7);
      for (let i = 0; i < 6; i++) {
        expect(requests[i]!["provider"] == null).toBe(true);
      }
      expect(requests[6]!["provider"]).toBe("aesLocal");
    } finally {
      await server.close();
    }
  });
});
