// Responsibility: Use-case test manifest discovery precedence, broker policy administration, ManifestBrokerInfo inspection, and end-to-end brokered configuration routing.
// Public interface:
// (none)

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as net from "node:net";
import * as crypto from "node:crypto";
import {
  ConfigurationClient,
  ConfigurationManifestAdmin,
  ConfigurationManifestReader,
  InMemoryKeyring
} from "../../src/index.js";
import type { ManifestBrokerInfo } from "../../src/manifest/ManifestBrokerInfo.js";
import { ProtectedFileSystem } from "../../src/fileSecurity/ProtectedFileSystem.js";

class TutorialBrokerServer {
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

  public static async start(handler: (request: Record<string, unknown>) => string): Promise<TutorialBrokerServer> {
    const id = crypto.randomUUID().replace(/-/g, "");
    const isWin = process.platform === "win32";
    const endpoint = isWin
      ? `\\\\.\\pipe\\nyssa-cfg-ts-tutorial-${id}`
      : path.join(os.tmpdir(), `nct-${id.slice(0, 12)}.sock`);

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

    return new TutorialBrokerServer(endpoint, server, sockets, !isWin);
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

describe("BrokerRouting Public Use-Case Workflow", () => {
  let homeDir: string;
  let prevUserProfile: string | undefined;
  let prevHome: string | undefined;

  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "nyssa-broker-routing-uc-"));
    ProtectedFileSystem.createDirectory(homeDir);
    const fakeProfile = path.join(homeDir, "os-home");
    ProtectedFileSystem.createDirectory(fakeProfile);
    prevUserProfile = process.env["USERPROFILE"];
    prevHome = process.env["HOME"];
    process.env["USERPROFILE"] = fakeProfile;
    process.env["HOME"] = fakeProfile;
  });

  afterEach(() => {
    if (prevUserProfile === undefined) {
      delete process.env["USERPROFILE"];
    } else {
      process.env["USERPROFILE"] = prevUserProfile;
    }
    if (prevHome === undefined) {
      delete process.env["HOME"];
    } else {
      process.env["HOME"] = prevHome;
    }
    try {
      fs.rmSync(homeDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("brokerPolicyAdmin_discoversLocalManifestConfiguresBrokerAndRoutesClientCalls", async () => {
    const runtimeRoot = path.join(homeDir, "service-runtime");
    fs.mkdirSync(runtimeRoot, { recursive: true });
    const localManifest = ConfigurationManifestReader.defaultManifestPath(runtimeRoot);

    const brokerStore = new Map<string, string>();
    const mockBroker = await TutorialBrokerServer.start((request) => {
      const op = request["operation"];
      const ns = String(request["namespace"] ?? "");
      const key = typeof request["key"] === "string" ? request["key"] : "";
      const address = `${ns}/${key}`;

      if (op === "set") {
        brokerStore.set(address, String(request["value"] ?? ""));
        return '{"ok":true}';
      }
      if (op === "get") {
        const value = brokerStore.get(address);
        return value !== undefined
          ? JSON.stringify({ ok: true, value })
          : '{"ok":false,"error":{"category":"NotFound","userMessage":"Missing.","technicalMessage":"missing"}}';
      }
      return '{"ok":false,"error":{"category":"Validation","userMessage":"Unsupported.","technicalMessage":"unsupported"}}';
    });

    try {
      expect(ConfigurationManifestAdmin.setApplication(localManifest, "TestApp").ok).toBe(true);
      expect(ConfigurationManifestAdmin.setBrokerPolicy(localManifest, true, mockBroker.endpoint).ok).toBe(true);
      expect(ConfigurationManifestAdmin.setApplicationBrokerOverride(localManifest, "TestApp", true).ok).toBe(true);

      // Act: resolve effective manifest path via runtimeRoot and inspect ManifestBrokerInfo
      const resolved = ConfigurationManifestReader.resolveEffectiveManifestPath({ runtimeRoot });
      const snapshot = ConfigurationManifestAdmin.readManifest(resolved.manifestPath).throwIfError();
      const brokerInfo: ManifestBrokerInfo | undefined = snapshot.broker;

      const clientRes = await ConfigurationClient.initialize({
        applicationName: "TestApp",
        runtimeRoot,
        keyring: new InMemoryKeyring()
      });
      expect(clientRes.ok).toBe(true);
      if (!clientRes.ok) return;

      const configuration = clientRes.value;
      expect((await configuration.set("database", "password", "brokered-secret", { provider: "aesLocal" })).ok).toBe(true);
      const fetched = (await configuration.get("database", "password")).throwIfError();

      // Assert
      expect(resolved.isLocalManifest).toBe(true);
      expect(path.resolve(resolved.manifestPath)).toBe(path.resolve(localManifest));
      expect(brokerInfo?.isEnabled).toBe(true);
      expect(brokerInfo?.endpoint).toBe(mockBroker.endpoint);
      expect(snapshot.applications).toHaveLength(1);
      expect(snapshot.applications[0]?.effectiveUseBroker).toBe(true);
      expect(fetched).toBe("brokered-secret");
      expect(brokerStore.get("database/password")).toBe("brokered-secret");
    } finally {
      await mockBroker.close();
    }
  });
});
