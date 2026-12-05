// Responsibility: Define a numbered schema migration step supporting universal or dialect-paired SQL.
// Public interface:
// `-- MigrationStep
//     +-- commandTimeoutSeconds
//     +-- getDownSql(dialect)
//     +-- getUpSql(dialect)
//     +-- isPostgresOnly
//     +-- new(params)
//     +-- number
//     +-- paired(number, sqliteUpSql, postgresUpSql, sqliteDownSql, postgresDownSql, commandTimeoutSeconds)
//     +-- postgres(number, upSql, downSql, commandTimeoutSeconds)
//     +-- postgresDownSql
//     +-- postgresUpSql
//     +-- sqliteDownSql
//     +-- sqliteUpSql
//     `-- universal(number, upSql, downSql, commandTimeoutSeconds)

import type { DbDialect } from "../DbDialect.js";

export class MigrationStep {
  public readonly number: number;
  public readonly sqliteUpSql: string;
  public readonly postgresUpSql: string;
  public readonly sqliteDownSql: string | undefined;
  public readonly postgresDownSql: string | undefined;
  public readonly commandTimeoutSeconds: number | undefined;
  public readonly isPostgresOnly: boolean;

  public constructor(params: {
    readonly number: number;
    readonly sqliteUpSql: string;
    readonly postgresUpSql: string;
    readonly sqliteDownSql?: string | undefined;
    readonly postgresDownSql?: string | undefined;
    readonly commandTimeoutSeconds?: number | undefined;
    readonly isPostgresOnly?: boolean;
  }) {
    this.number = params.number;
    this.sqliteUpSql = params.sqliteUpSql;
    this.postgresUpSql = params.postgresUpSql;
    this.sqliteDownSql = params.sqliteDownSql;
    this.postgresDownSql = params.postgresDownSql;
    this.commandTimeoutSeconds = params.commandTimeoutSeconds;
    this.isPostgresOnly = params.isPostgresOnly ?? false;
  }

  public static universal(
    number: number,
    upSql: string,
    downSql?: string,
    commandTimeoutSeconds?: number
  ): MigrationStep {
    return new MigrationStep({
      number,
      sqliteUpSql: upSql,
      postgresUpSql: upSql,
      sqliteDownSql: downSql,
      postgresDownSql: downSql,
      commandTimeoutSeconds
    });
  }

  public static paired(
    number: number,
    sqliteUpSql: string,
    postgresUpSql: string,
    sqliteDownSql?: string,
    postgresDownSql?: string,
    commandTimeoutSeconds?: number
  ): MigrationStep {
    return new MigrationStep({
      number,
      sqliteUpSql,
      postgresUpSql,
      sqliteDownSql,
      postgresDownSql,
      commandTimeoutSeconds
    });
  }

  public static postgres(
    number: number,
    upSql: string,
    downSql?: string,
    commandTimeoutSeconds?: number
  ): MigrationStep {
    return new MigrationStep({
      number,
      sqliteUpSql: "",
      postgresUpSql: upSql,
      sqliteDownSql: undefined,
      postgresDownSql: downSql,
      commandTimeoutSeconds,
      isPostgresOnly: true
    });
  }

  public getUpSql(dialect: DbDialect): string {
    if (dialect === "sqlite") {
      if (this.isPostgresOnly) {
        throw new Error(`Migration step ${this.number} targets PostgreSQL only.`);
      }
      return this.sqliteUpSql;
    }
    return this.postgresUpSql;
  }

  public getDownSql(dialect: DbDialect): string | undefined {
    if (dialect === "sqlite") {
      if (this.isPostgresOnly) {
        throw new Error(`Migration step ${this.number} targets PostgreSQL only.`);
      }
      return this.sqliteDownSql;
    }
    return this.postgresDownSql;
  }
}
