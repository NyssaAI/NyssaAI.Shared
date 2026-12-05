// Responsibility: Parse and validate PGlite embedded and PostgreSQL wire connection strings.
// Public interface:
// `-- parsePgliteTarget(connectionString)

import type pg from "pg";
import { DbProviderPostgres } from "./DbProviderPostgres.js";

function splitEmbeddedHostPort(host: string): { host: string; port?: number } {
  if (host.startsWith("/") || host.startsWith("@") || host.includes(",")) {
    return { host };
  }
  const colon = host.lastIndexOf(":");
  if (colon === -1) {
    return { host };
  }
  const prevColon = host.slice(0, colon).lastIndexOf(":");
  const closingBracket = host.lastIndexOf("]");
  const hasPort = prevColon === -1 || (colon > closingBracket && prevColon < closingBracket);
  if (!hasPort) {
    return { host };
  }
  const portStr = host.slice(colon + 1);
  const port = Number(portStr);
  if (!/^\d+$/.test(portStr) || !Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("Pglite PostgreSQL Host contains an invalid embedded port.");
  }
  return { host: host.slice(0, colon), port };
}

function parseWireUri(uriText: string): pg.PoolConfig {
  let url: URL;
  try {
    url = new URL(uriText);
  } catch {
    throw new Error("Pglite PostgreSQL URI is invalid.");
  }
  if (!url.hostname) {
    throw new Error("Pglite PostgreSQL URI requires a host.");
  }
  if (url.port !== "") {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error("Pglite PostgreSQL URI has an invalid port.");
    }
  }
  const dbPath = url.pathname.replace(/^\/+/, "");
  if (dbPath.includes("/")) {
    throw new Error("Pglite PostgreSQL URI contains an invalid database path.");
  }
  const poolConfig = DbProviderPostgres.parseConnectionString(uriText);
  return { ...poolConfig, max: poolConfig.max ?? 1 };
}

function parseWireKeyValue(connectionString: string): pg.PoolConfig {
  for (const part of connectionString.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "port") {
      const port = Number(val);
      if (!/^\d+$/.test(val) || !Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error("Pglite PostgreSQL connection settings contain an invalid Port.");
      }
    } else if (key === "minpoolsize" && (!/^\d+$/.test(val) || Number(val) < 0)) {
      throw new Error("Pglite PostgreSQL connection settings contain an invalid MinPoolSize.");
    } else if (key === "maxpoolsize" && (!/^\d+$/.test(val) || Number(val) <= 0)) {
      throw new Error("Pglite PostgreSQL connection settings contain an invalid MaxPoolSize.");
    }
  }

  const poolConfig = DbProviderPostgres.parseConnectionString(connectionString);
  const host = poolConfig.host?.trim() ?? "";
  if (!host) {
    throw new Error("Pglite PostgreSQL connection settings require a non-empty Host.");
  }

  const splitHost = splitEmbeddedHostPort(host);
  if (splitHost.port !== undefined) {
    poolConfig.host = splitHost.host;
    if (poolConfig.port === undefined) {
      poolConfig.port = splitHost.port;
    }
  }

  const max = poolConfig.max ?? 1;
  if (poolConfig.min !== undefined && poolConfig.min > max) {
    throw new Error("Pglite PostgreSQL MinPoolSize cannot exceed MaxPoolSize.");
  }
  return { ...poolConfig, max };
}

export function parsePgliteTarget(
  connectionString: string
): { readonly kind: "embedded"; readonly dataDir: string } | { readonly kind: "wire"; readonly poolConfig: pg.PoolConfig } {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    throw new Error("Pglite connection string cannot be empty.");
  }

  const lower = trimmed.toLowerCase();
  if (lower === "memory://" || lower === ":memory:") {
    return { kind: "embedded", dataDir: "memory://" };
  }

  if (lower.startsWith("pglite://")) {
    const rest = trimmed.slice("pglite://".length).trim();
    if (!rest) {
      throw new Error("Pglite connection URI cannot be empty.");
    }
    const restLower = rest.toLowerCase();
    if (restLower === "memory://" || restLower === ":memory:") {
      return { kind: "embedded", dataDir: "memory://" };
    }
    if (rest.includes("://")) {
      throw new Error("Pglite connection URI contains an invalid nested scheme.");
    }
    return { kind: "embedded", dataDir: rest };
  }

  if (lower.startsWith("postgres://") || lower.startsWith("postgresql://")) {
    return { kind: "wire", poolConfig: parseWireUri(trimmed) };
  }

  if (trimmed.includes("://")) {
    throw new Error("Pglite connection URI must use pglite://, memory://, postgres://, or postgresql://.");
  }

  const dataSourceMatch = /^\s*data\s*source\s*=\s*([^;]*)(?:;.*)?$/i.exec(trimmed);
  if (dataSourceMatch) {
    const dataSource = dataSourceMatch[1]?.trim() ?? "";
    if (!dataSource) {
      throw new Error("Invalid Pglite Data Source: empty value.");
    }
    const dsLower = dataSource.toLowerCase();
    if (dsLower === ":memory:" || dsLower === "memory://") {
      return { kind: "embedded", dataDir: "memory://" };
    }
    return { kind: "embedded", dataDir: dataSource };
  }

  if (trimmed.includes("=")) {
    return { kind: "wire", poolConfig: parseWireKeyValue(trimmed) };
  }

  return { kind: "embedded", dataDir: trimmed };
}
